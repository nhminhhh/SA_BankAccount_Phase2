# Kiến trúc hệ thống — Phase 2

[Mục lục Pha 2](README.md) · [README dự án](../../README.md)

## 1. Tổng quan kiến trúc Pha 2

Hệ thống giữ mô hình **Modular Monolith** (một codebase NestJS duy nhất theo **Clean Architecture / Hexagonal Architecture** với 3 bounded context `identity`, `accounts`, `money-movement`; khung rỗng `staff-support` ở Pha 1 đã được xóa), nhưng ở tầng triển khai được nâng cấp thành **Nginx API Gateway + Process-level Bulkhead** (`auth-api` và `core-api`) dùng chung **PostgreSQL 15** và **Redis 7** (tùy chọn).

```mermaid
flowchart TD
    Client["Client / Grafana k6"] --> Nginx["Nginx API Gateway - cổng 3000, rate limit, X-Request-Id, chặn /metrics"]
    Nginx -->|/api/v1/auth| AuthAPI["auth-api - SERVICE_ROLE=auth, 1.5 vCPU, bcrypt và JWT Refresh"]
    Nginx -->|/api/v1/accounts, /transfers| CoreAPI["core-api - SERVICE_ROLE=core, 2.5 vCPU"]

    AuthAPI --> PG[("PostgreSQL 15 - pg.Pool max 10")]

    subgraph CoreFlow["Bên trong core-api"]
        ReadUC["Query side - GET accounts"] --> Cache["RedisAccountReadCache và CircuitBreaker"]
        WriteUC["Command side - Nạp, Rút, Chuyển"] --> InvUOW["CacheInvalidatingUnitOfWork - xóa cache sau COMMIT"]
        InvUOW --> PUOW["PrismaUnitOfWork - WriteQueue, Retry, lock_timeout, FOR UPDATE"]
    end

    CoreAPI --> ReadUC
    CoreAPI --> WriteUC
    Cache -->|HIT| Redis[("Redis 7 - TTL 30s, noeviction")]
    Cache -->|MISS hoặc Redis lỗi| PG
    PUOW --> PG
    InvUOW -.->|INCR version sau COMMIT| Redis
```

---

## 2. Bốn mảng cải tiến kiến trúc & chi tiết triển khai

### Mảng A — Bảo mật, API Gateway & Auth Bulkhead ([ADR-0001](../adr/0001-auth-bulkhead-and-gateway.md))

- **Nginx API Gateway ([`nginx/nginx.conf`](../../nginx/nginx.conf)):**
  - Định tuyến `/api/v1/auth/*` sang `upstream auth_api` (`auth_limit = 15r/s`, `burst = 30 nodelay`) và phần còn lại sang `upstream core_api` (`api_limit = 100r/s`, `burst = 100 nodelay`).
  - Vượt ngưỡng trả JSON chuẩn `429 RATE_LIMIT_EXCEEDED` kèm `meta.requestId`.
  - Chặn truy cập từ bên ngoài tới `GET /metrics` (chỉ cho phép `127.0.0.1` và dải mạng nội bộ).
  - Giữ nguyên `X-Request-Id` hợp lệ từ client hoặc sinh `$request_id` để trace xuyên gateway.
- **Process-level Bulkhead ([`src/app.module.ts`](../../src/app.module.ts), [`docker-compose.yml`](../../docker-compose.yml)):**
  - Biến `SERVICE_ROLE` (`all | auth | core`): `auth-api` (`1.5` vCPU) chỉ mở HTTP `IdentityModule`; `core-api` (`2.5` vCPU) chạy `AccountsModule` + `MoneyMovementModule`.
  - Giữ nguyên `BCRYPT_ROUNDS=12` (không hạ bảo mật); khi `login` bão hòa CPU của `auth-api`, `core-api` vẫn giữ nguyên năng lực phục vụ đọc/ghi tiền tệ.
- **Refresh Token Rotation & Thu hồi phiên ([`refresh-token.use-case.ts`](../../src/modules/identity/application/use-cases/refresh-token.use-case.ts), [`logout.use-case.ts`](../../src/modules/identity/application/use-cases/logout.use-case.ts)):**
  - `POST /auth/login` cấp cặp `accessToken` + `refreshToken` (lưu SHA-256 `tokenHash` vào bảng `refresh_tokens`).
  - `POST /auth/refresh` xoay vòng token nguyên tử bằng `revokeIfActive` (`updateMany` kiểm tra `revokedAt IS NULL`); nếu phát hiện dùng lại token đã thu hồi (**reuse detection**), lập tức thu hồi toàn bộ phiên của user đó và trả `401 UNAUTHORIZED`.
  - `POST /auth/logout` thu hồi refresh token (`204 No Content`).
- **Tăng cường bảo mật ứng dụng:**
  - `RateLimitGuard` ([`rate-limit.guard.ts`](../../src/common/security/guards/rate-limit.guard.ts)): bật `trust proxy = 1` trong `main.ts` và đọc `req.ip` (không tin header `X-Forwarded-For` thô); hỗ trợ `scope: "auth"` để tôn trọng `AUTH_RATE_LIMIT_MAX` và `RATE_LIMIT_MAX` từ env.
  - `BcryptPasswordHasher` ([`bcrypt-password-hasher.ts`](../../src/modules/identity/infrastructure/security/bcrypt-password-hasher.ts)): sinh `dummyHash` lúc khởi động theo đúng `BCRYPT_ROUNDS` để chống timing attack.
  - `RegisterUserUseCase`: bắt lỗi unique `P2002` khi đăng ký trùng email đồng thời để trả `409 EMAIL_EXISTS` thay vì `500`.
  - [`security-headers.middleware.ts`](../../src/common/http/middleware/security-headers.middleware.ts) & [`main.ts`](../../src/main.ts): gỡ `X-Powered-By`, gắn `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `X-DNS-Prefetch-Control`, `Cross-Origin-Opener-Policy`, `Permissions-Policy`, `Strict-Transport-Security` (khi `NODE_ENV=production`); cấu hình CORS whitelist (`CORS_ORIGINS`); tắt Swagger ở `production` (`SWAGGER_ENABLED`); bắt buộc `JWT_ACCESS_SECRET` tối thiểu `32` ký tự trong [`env.schema.ts`](../../src/common/config/env.schema.ts).

---

### Mảng B — Chống nghẽn Tài khoản nóng, Idempotency & Toàn vẹn dữ liệu ([ADR-0002](../adr/0002-hot-account-contention-and-idempotency.md))

Để bảo vệ PostgreSQL khỏi tắc nghẽn connection pool khi 20+ VU cùng ghi vào một tài khoản nóng, `PrismaUnitOfWork` kết hợp **3 lớp phòng thủ xếp chồng**:

1. **Lớp 1 — Hàng đợi phân vùng theo tài khoản (`InProcessPartitionedWriteQueue`, [`in-process-partitioned-write-queue.ts`](../../src/modules/money-movement/infrastructure/concurrency/in-process-partitioned-write-queue.ts)):**
   - Tuần tự hóa các lệnh ghi có cùng `partitionKeys` (`[accountId]` cho nạp/rút, `[sourceAccountId, destAccountId]` cho chuyển khoản) ở RAM **trước khi** mở DB transaction; các tài khoản khác nhau vẫn chạy song song.
   - Dedup và sắp xếp `partitionKeys` tăng dần (`sort()`) để tránh deadlock ngay ở tầng queue.
   - **Backpressure & Timeout:** tối đa `200` request/lane (`WRITE_QUEUE_MAX_DEPTH`), chờ tối đa `15.000 ms` (`WRITE_QUEUE_TIMEOUT_MS`); vượt ngưỡng trả ngay `503 SERVICE_UNAVAILABLE` (`ServiceBusyError`).
   - **Baton passing & dọn bộ nhớ:** khi một request đang đợi bị timeout, nó đợi người đứng trước hoàn tất rồi mới nhường lượt cho người sau (`void previous.then(release)`); khi lane rỗng sẽ xóa khỏi `Map` để tránh rò rỉ RAM.
2. **Lớp 2 — Giới hạn chờ khóa PostgreSQL (`SET LOCAL lock_timeout`):**
   - Đầu mỗi `prisma.$transaction`, [`PrismaUnitOfWork`](../../src/modules/money-movement/infrastructure/persistence/prisma-unit-of-work.ts) chạy `SELECT set_config('lock_timeout', '${lockTimeoutMs}ms', true)` (mặc định `5000ms`, tham số `true` tương đương `SET LOCAL` nên không ảnh hưởng tới connection khác trong pool).
3. **Lớp 3 — Retry có chọn lọc (`withTransientDbRetry`, [`transient-db-retry.ts`](../../src/modules/money-movement/infrastructure/persistence/transient-db-retry.ts)):**
   - Thử lại tối đa `3` lần (`DB_RETRY_MAX_ATTEMPTS`) với **exponential backoff + jitter** (`50ms → 100ms`, trần `500ms`, nhân hệ số ngẫu nhiên `[0.5, 1.0)`).
   - Chỉ retry mã lỗi hạ tầng thoáng qua: Prisma `P2034`, `P2024`; PostgreSQL `40P01` (deadlock), `40001` (serialization failure), `55P03` (lock timeout) — có dò chuỗi `cause` tối đa 4 lớp và `meta.driverAdapterError.cause.originalCode`.
   - Chặn ngay `error instanceof AppError`: **tuyệt đối không retry** lỗi nghiệp vụ (`INSUFFICIENT_FUNDS`, `ACCOUNT_NOT_ACTIVE`, `IDEMPOTENCY_KEY_CONFLICT`, `VALIDATION_ERROR`). Hết lượt retry trả `503 ServiceBusyError`.

**Các cải tiến toàn vẹn dữ liệu & độ tin cậy đi kèm:**
- **Idempotency + SHA-256 `requestHash`:** hỗ trợ cho cả `POST /transfers` (header bắt buộc) và `POST /accounts/:accountId/transactions` (header tùy chọn) qua [`idempotency-hash.util.ts`](../../src/modules/money-movement/application/idempotency-hash.util.ts), [`single-account-transaction.helper.ts`](../../src/modules/money-movement/application/use-cases/single-account-transaction.helper.ts) và [`transfer-money.use-case.ts`](../../src/modules/money-movement/application/use-cases/transfer-money.use-case.ts).
- **Mapper `Decimal -> string` tường minh:** xóa bỏ ép kiểu `as unknown as` trong `PrismaUnitOfWork` bằng `mapTransactionRecord` và `mapTransferRecord` gọi `.toString()`.
- **Chính xác nghiệp vụ & gom miền giá trị:** tách `409 AccountClosedError` (`ACCOUNT_NOT_ACTIVE`) khi tài khoản đích đã đóng; gom `Money.MAX_VND` + `exceedsMax()` vào [`money.value-object.ts`](../../src/common/domain/value-objects/money.value-object.ts); `CloseAccountUseCase` retry tối đa 3 lần và trả `409 ACCOUNT_CLOSE_CONFLICT` thay cho `500`; `generateAccountNumber()` sinh từ `1` để không bao giờ ra `"000000000000"`.
- **PgBouncer tùy chọn:** [`docker-compose.pgbouncer.yml`](../../docker-compose.pgbouncer.yml) và [`pgbouncer.ini`](../../infra/pgbouncer/pgbouncer.ini) được giữ ở dạng override tùy chọn cho kịch bản scale ngang nhiều replica `core-api` (tránh over-engineering ở 1 instance).

---

### Mảng C — CQRS nhẹ, Redis Cache-Aside, Circuit Breaker & Cursor Pagination ([ADR-0003](../adr/0003-cqrs-read-cache-and-cursor-pagination.md))

- **Redis Read Cache theo Version Key ([`redis-account-read-cache.ts`](../../src/modules/accounts/infrastructure/cache/redis-account-read-cache.ts)):**
  - Cache dữ liệu cho `GET /accounts` và `GET /accounts/{accountId}` với TTL ngắn (mặc định `30s`, `CACHE_TTL_SECONDS`).
  - Khóa cache gắn `ver:{userId}` (và `epoch` toàn cục); khi có ghi thành công, chỉ cần `INCR ver:{userId}` để vô hiệu hóa toàn bộ entry chi tiết + danh sách của user đó.
  - Để trống `REDIS_URL` sẽ tự động tắt cache và đọc thẳng PostgreSQL như Pha 1.
- **Post-Commit Cache Invalidation ([`cache-invalidating-unit-of-work.ts`](../../src/modules/money-movement/infrastructure/cache/cache-invalidating-unit-of-work.ts), [`cache-invalidating-account.repository.ts`](../../src/modules/accounts/infrastructure/cache/cache-invalidating-account.repository.ts)):**
  - Decorator bọc ngoài `PrismaUnitOfWork` (vẫn chuyển tiếp `partitionKeys` và `findAccountIdByNumber` xuống inner UoW) và `PrismaAccountRepository`.
  - Chỉ xóa cache **sau khi** transaction `COMMIT` thành công (rollback hoặc replay idempotent không đụng cache; chuyển khoản invalidate cả chủ nguồn lẫn chủ đích).
  - Nếu Redis lỗi lúc invalidate sau commit, decorator nuốt lỗi + ghi log cảnh báo để không biến giao dịch đã ghi tiền thành `500`.
- **Circuit Breaker bảo vệ Redis ([`circuit-breaker.ts`](../../src/common/resilience/circuit-breaker.ts)):**
  - Bọc mọi lệnh Redis kèm timeout mặc định `200ms` (`REDIS_COMMAND_TIMEOUT_MS`). Đạt `5` lỗi liên tiếp (`CACHE_BREAKER_FAILURE_THRESHOLD`) → chuyển `OPEN` và đọc/ghi thẳng PostgreSQL; sau `10s` (`CACHE_BREAKER_RESET_TIMEOUT_MS`) chuyển `HALF_OPEN` thử kết nối lại.
- **Cursor-based (Keyset) Pagination ([`transaction-cursor.ts`](../../src/modules/money-movement/application/pagination/transaction-cursor.ts), [`prisma-transaction-query.ts`](../../src/modules/money-movement/infrastructure/persistence/prisma-transaction-query.ts)):**
  - Thay `OFFSET + COUNT(*)` bằng keyset `(created_at, id) < (cursor)` trên index `idx_transactions_account_created` với độ chính xác **micro-giây** trong cursor base64url.
  - Kiểm tra `from <= to` trước khi query DB và từ chối tham số cũ `?page=`.

---

### Mảng D — Observability, Health Monitoring & Architecture Boundary Test ([ADR-0004](../adr/0004-observability-and-health-monitoring.md))

- **Health Probes ([`health.controller.ts`](../../src/infrastructure/health/health.controller.ts), [`health.service.ts`](../../src/infrastructure/health/health.service.ts)):**
  - `GET /health/live`: liveness probe nhẹ, không chạm DB/Redis.
  - `GET /health/ready`: readiness probe (được dùng bởi `Dockerfile` `HEALTHCHECK`) chạy `SELECT 1` PostgreSQL (timeout `2s`) và `PING` Redis (timeout `500ms`); trả `200 ok` khi đều khỏe, `200 degraded` khi chỉ Redis lỗi/circuit open, và `503 SERVICE_UNAVAILABLE` khi PostgreSQL lỗi hoặc app đang shutdown.
- **Prometheus Metrics & Structured JSON Logging ([`metrics.service.ts`](../../src/common/observability/metrics.service.ts), [`logger.service.ts`](../../src/common/observability/logger.service.ts), [`http-logging.interceptor.ts`](../../src/common/http/interceptors/http-logging.interceptor.ts)):**
  - `GET /metrics` cung cấp `http_request_duration_seconds`, `http_requests_total` (theo route template, tránh bùng nổ cardinality), `cache_operations_total`, `circuit_breaker_state`, `circuit_breaker_transitions_total` và các gauge pool PostgreSQL (`db_pool_connections_total`, `db_pool_connections_idle`, `db_pool_requests_waiting`, `db_pool_connections_max`).
  - Access log JSON một dòng (`LOG_FORMAT=json`), giữ `requestId` và redact các trường nhạy cảm (`password`, `passwordHash`, `accessToken`, `refreshToken`, `authorization`, `idempotencyKey`...).
- **Architecture Boundary Test ([`test/unit/architecture.spec.ts`](../../test/unit/architecture.spec.ts)):**
  - Chạy trong Jest & CI để đảm bảo:
    - Tầng `domain/` của mọi module không import `@nestjs/`, `express`, `@prisma/client`, `ioredis`, `pg`, `bcrypt`, `jsonwebtoken`, `prom-client`, `/infrastructure/`, `/presentation/`.
    - Tầng `application/` không import `express`, `@prisma/client`, `ioredis`, `pg`, `bcrypt`, `jsonwebtoken`, `/infrastructure/`, `/presentation/`.

---

## 3. Thứ tự xử lý HTTP Request trong NestJS ([`src/main.ts`](../../src/main.ts), [`src/app.module.ts`](../../src/app.module.ts))

```text
Request
  -> securityHeadersMiddleware (HTTP security headers)
  -> requestIdMiddleware (giữ X-Request-Id hợp lệ từ Gateway hoặc sinh UUID)
  -> httpMetricsMiddleware (đo duration & đếm request Prometheus)
  -> RateLimitGuard (APP_GUARD — đọc req.ip với trust proxy = 1)
  -> AccessTokenGuard (APP_GUARD — bỏ qua route @Public(), xác thực Bearer JWT)
  -> HttpLoggingInterceptor (pre) & ResponseEnvelopeInterceptor (pre)
  -> ValidationPipe (whitelist: true, forbidNonWhitelisted: true)
  -> Controller -> UseCase -> Port / Adapter (Cache / UnitOfWork / DB)
  -> ResponseEnvelopeInterceptor (post) -> HttpLoggingInterceptor (post)
  -> (Nếu có lỗi) GlobalExceptionFilter -> chuẩn hóa JSON error + meta.requestId
```

---

## 4. Cấu trúc mã nguồn `src/` thực tế (Phase 2)

```text
src/
├── app.module.ts                         # Ghép module theo SERVICE_ROLE & đăng ký APP_GUARD
├── main.ts                               # trust proxy, prefix /api/v1 (exclude health/metrics), CORS, Swagger
├── common/
│   ├── config/                           # app.config, cache.config, database.config, jwt.config, env.schema
│   ├── domain/                           # AppError, ValidationError, Money (bigint + MAX_VND)
│   ├── http/                             # filters, interceptors, middleware (security/requestId/metrics), pipes, swagger
│   ├── observability/                    # LoggerService (JSON/text), MetricsService, MetricsController (/metrics)
│   ├── resilience/                       # CircuitBreaker (CLOSED / OPEN / HALF_OPEN)
│   └── security/                         # AccessTokenGuard, RateLimitGuard, decorators, TokenServicePort
├── infrastructure/
│   ├── health/                           # HealthModule, HealthController (/health/live, /health/ready), HealthService
│   ├── prisma/                           # PrismaModule, PrismaService (pg.Pool + ping + getPoolStats)
│   └── redis/                            # RedisModule, redis.factory (timeout + breaker), redis.tokens
└── modules/
    ├── identity/
    │   ├── domain/                       # User, EmailAlreadyExistsError, InvalidCredentialsError
    │   ├── application/                  # ports (user, password-hasher, refresh-token), use-cases (register, login, refresh, logout), utils
    │   ├── infrastructure/               # PrismaUserRepository, PrismaRefreshTokenRepository, BcryptPasswordHasher, JwtTokenService
    │   └── presentation/http/            # AuthController, DTOs, auth-response.schema
    ├── accounts/
    │   ├── domain/                       # BankAccount, AccountStatus, AccountType, errors (AccountCloseConflictError...)
    │   ├── application/                  # ports (repository, read-cache, facade), use-cases (open, list, get, close)
    │   ├── infrastructure/               # cache (RedisAccountReadCache, codec, CacheInvalidatingAccountRepository), PrismaAccountRepository
    │   └── presentation/http/            # AccountsController, DTOs, account-response.schema
    └── money-movement/
        ├── domain/                       # errors (InsufficientFunds, AccountClosed, IdempotencyKeyConflict, ServiceBusy...)
        ├── application/                  # idempotency-hash.util, pagination/transaction-cursor, ports, use-cases + single-account helper
        ├── infrastructure/               # cache (CacheInvalidatingUnitOfWork), concurrency (WriteQueue), persistence (PrismaUnitOfWork, retry, query)
        └── presentation/http/            # TransactionController, TransfersController, idempotency-key.util, DTOs
```
