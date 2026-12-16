# SA Bank Account — Phase 2 (Cải tiến Kiến trúc & Hiệu năng)

Dự án môn học **Kiến trúc Phần mềm** — Pha 2 cải tiến từ bản gốc [`HUY-TD16/SA_BankAccount`](https://github.com/HUY-TD16/SA_BankAccount) (nhánh baseline [`phase1-baseline`](https://github.com/nhminhhh/SA_BankAccount_Phase2/tree/phase1-baseline), commit `335f0e6`), tập trung giải quyết các điểm nghẽn khi tải hỗn hợp, bảo mật xác thực, tranh chấp tài khoản nóng, độ tin cậy giao dịch và khả năng quan sát hệ thống.

## Tóm tắt 4 mảng cải tiến Pha 2

| Mảng cải tiến | Thay đổi chính ở Pha 2 | Tài liệu quyết định |
| :--- | :--- | :--- |
| **Bảo mật & Cô lập CPU Auth** | Nginx API Gateway (`limit_req_zone`, `X-Request-Id`, chặn `/metrics`), Process-level Bulkhead (`auth-api` vs `core-api`), Refresh Token rotation + reuse detection, `RateLimitGuard`, `securityHeadersMiddleware`, tắt Swagger ở `production`, đồng bộ `DUMMY_HASH` theo `BCRYPT_ROUNDS` | [ADR-0001](docs/adr/0001-auth-bulkhead-and-gateway.md) |
| **Tài khoản nóng & Idempotency** | `InProcessPartitionedWriteQueue` (sharded theo `accountId`), `SET LOCAL lock_timeout`, retry chọn lọc transient DB errors (`40P01`, `40001`, `55P03`, `P2034`, `P2024`), `requestHash` SHA-256 (`409 IDEMPOTENCY_KEY_CONFLICT`) cho cả chuyển khoản và nạp/rút, fix ép kiểu `Decimal -> string`, tách `409 ACCOUNT_NOT_ACTIVE` cho tài khoản đích đóng, gom `Money.MAX_VND`, thêm PgBouncer optional | [ADR-0002](docs/adr/0002-hot-account-contention-and-idempotency.md) |
| **Đọc & Phân trang sao kê** | CQRS nhẹ + Redis Cache-Aside theo version key (invalidate sau khi `COMMIT` thành công) + Circuit Breaker fallback về PostgreSQL; nâng cấp lịch sử giao dịch sang Cursor (keyset) Pagination độ chính xác micro-giây | [ADR-0003](docs/adr/0003-cqrs-read-cache-and-cursor-pagination.md) |
| **Quan sát & Kiểm chứng** | `/health/live`, `/health/ready`, `/metrics` (Prometheus), Structured JSON logging, Architecture Boundary Test (`test/unit/architecture.spec.ts`), GitHub Actions CI | [ADR-0004](docs/adr/0004-observability-and-health-monitoring.md) |

### Kết quả đo Trước / Sau trên cùng 1 phiên Kaggle CPU (4 vCPU, 30 GiB RAM)

> Đo 3 lượt × 60s (cộng 10s warm-up) xen kẽ `before` (`335f0e6`) và `after` (`c724cf4`), `BCRYPT_ROUNDS=12`, **0% lỗi**, **72/72 lượt đối soát số dư chính xác 100%** ([Báo cáo đầy đủ](docs/performance/phase2-load-test.md) · [Notebook Kaggle](https://www.kaggle.com/code/nhatminhnguyenn/notebook1be64766f5)).

| Kịch bản | Trước RPS → Sau RPS | Trước p95 → Sau p95 (ms) | Ghi chú |
| :--- | ---: | ---: | :--- |
| **Mixed: Đọc tài khoản (20 VU)** | 123.95 → **185.88 (+50.0%)** | 95.49 → **12.53 (-86.9%)** | Hết bị login kéo chậm nhờ Bulkhead + Cache-Aside |
| **Mixed: Rút tiền (20 VU)** | 69.37 → **100.88 (+45.4%)** | 458.63 → **123.07 (-73.2%)** | p99 giảm 77.0% (`652.45 → 150.25 ms`) |
| **Mixed: Login (20 VU)** | 12.50 → 4.20 (-66.4%) | 1,715.23 → 5,067.92 | Chủ đích ghim `auth-api` ở 1 vCPU để bảo vệ `core-api` |
| **Đơn lẻ: Rút tiền (20 VU)** | 148.87 → 112.77 (-24.2%) | 88.76 → 95.93 (+8.1%) | **p99 giảm 37.6%** (`171.67 → 107.20 ms`); đánh đổi chi phí queue + Idempotency |
| **Đơn lẻ: Đọc (1 VU / 20 VU)** | 9.60→9.65 / 191.17→184.42 | 3.46→3.18 / 6.13→11.75 | CPU ở 20 VU giảm 32.3% (`31.13% → 21.07%`) |

---

## 1. Công nghệ sử dụng

- **Ngôn ngữ & Runtime:** TypeScript, Node.js v24 LTS (`v24.22.0`).
- **Framework Backend:** NestJS 12 trên nền Express (`trust proxy = 1`, Middleware, Guards, Interceptors, ValidationPipe, GlobalExceptionFilter).
- **Cơ sở dữ liệu & ORM:** PostgreSQL 15 (`ACID`, `SELECT ... FOR UPDATE`, `SET LOCAL lock_timeout`, 12 CHECK constraints) + Prisma 7 (`@prisma/adapter-pg` + `pg.Pool` có giới hạn).
- **Cache & Rate Limit:** Redis 7 (`noeviction`, TTL ngắn 30s + Circuit Breaker), Nginx 1.27 API Gateway (`limit_req_zone`), `RateLimitGuard` tầng ứng dụng.
- **Bảo mật & Tài liệu API:** JWT Access + Refresh Token Rotation (SHA-256 hash trong `refresh_tokens`), `bcrypt` (cost 12), `securityHeadersMiddleware`, Swagger / OpenAPI 3.0.
- **Quan sát & Kiểm thử:** Structured JSON logging, Prometheus `/metrics`, Health probes (`/health/live`, `/health/ready`), Jest, Grafana k6, GitHub Actions CI.

---

## 2. Kiến trúc Pha 2 & các cơ chế đảm bảo an toàn

Hệ thống giữ mô hình **Modular Monolith** theo **Clean Architecture & Hexagonal Architecture** (3 module nghiệp vụ: `identity`, `accounts`, `money-movement`), nhưng triển khai theo **API Gateway + Process-level Bulkhead** (`auth-api` & `core-api`) để cô lập CPU-bound `bcrypt` khỏi luồng tiền tệ:

```mermaid
flowchart TD
    Client["Client / Grafana k6"] --> Gateway["Nginx API Gateway - cổng 3000, rate limit, X-Request-Id, chặn /metrics"]
    Gateway -->|/api/v1/auth| AuthAPI["auth-api - SERVICE_ROLE=auth, 1.5 vCPU, bcrypt và JWT Refresh"]
    Gateway -->|/api/v1/accounts, /transfers| CoreAPI["core-api - SERVICE_ROLE=core, 2.5 vCPU"]

    AuthAPI --> DB[("PostgreSQL 15 - 5 bảng, 12 CHECK constraints")]
    CoreAPI -->|Đọc GET accounts| Cache["RedisAccountReadCache và CircuitBreaker"]
    Cache -->|HIT| Redis[("Redis 7 - TTL 30s, noeviction")]
    Cache -->|MISS hoặc Redis lỗi| DB
    CoreAPI -->|Ghi Nạp, Rút, Chuyển| UOW["CacheInvalidatingUnitOfWork và PrismaUnitOfWork - Queue, Retry, lock_timeout, FOR UPDATE"]
    UOW --> DB
    UOW -.->|INCR version sau COMMIT| Redis
```

### 5 cơ chế cốt lõi ở Pha 2

1. **Auth Bulkhead & Refresh Token Rotation:** Tách `auth-api` (`SERVICE_ROLE=auth`) khỏi `core-api` (`SERVICE_ROLE=core`) sau Nginx Gateway; hỗ trợ `/auth/refresh` (xoay vòng nguyên tử, phát hiện reuse token) và `/auth/logout` (thu hồi phiên).
2. **Bảo vệ tài khoản nóng 3 lớp (`PrismaUnitOfWork`):** `InProcessPartitionedWriteQueue` xếp hàng theo `accountId` trên RAM trước khi mở DB connection (sort keys, giới hạn độ sâu `200`, timeout `15s`, baton passing) → `SET LOCAL lock_timeout = 5000ms` → `withTransientDbRetry` (tối đa 3 lần với backoff + jitter, chỉ retry `40P01`/`40001`/`55P03`/`P2034`/`P2024`, tuyệt đối không retry lỗi nghiệp vụ).
3. **Khóa dòng & Sắp xếp thứ tự khóa:** Giao dịch đọc/ghi số dư dùng `SELECT ... FOR UPDATE`; chuyển khoản luôn khóa theo thứ tự UUID tăng dần (`firstId < secondId`) để triệt tiêu deadlock.
4. **Idempotency + SHA-256 `requestHash` toàn diện:** Áp dụng cho cả `POST /transfers` (header bắt buộc) và `POST /accounts/{accountId}/transactions` (header tùy chọn) kèm `UNIQUE INDEX` và DB CHECK constraints — trùng payload trả `200 OK` (replay), khác payload trả `409 IDEMPOTENCY_KEY_CONFLICT`.
5. **CQRS nhẹ + Tiền tệ chính xác (`bigint`):** `GET /accounts*` đọc qua Redis Cache-Aside với version key và chỉ invalidate **sau `COMMIT`**; mọi phép tính tiền tệ dùng `Money` (`bigint`, `MAX_VND`) và lưu `DECIMAL(18, 0)` dưới PostgreSQL kèm 12 CHECK constraints.

---

## 3. Danh sách API (11 REST API + 3 endpoint hạ tầng)

Base URL nghiệp vụ: `http://localhost:3000/api/v1` (trừ nhóm `/auth/*`, các endpoint yêu cầu `Authorization: Bearer <accessToken>`).

| Phương thức | Endpoint | Xác thực | Mô tả chức năng | HTTP Status |
| :--- | :--- | :---: | :--- | :---: |
| `POST` | `/auth/register` | Không | Đăng ký người dùng mới (bắt race condition `P2002`) | `201 Created` |
| `POST` | `/auth/login` | Không | Đăng nhập nhận `accessToken`, `refreshToken` và `user` | `200 OK` |
| `POST` | `/auth/refresh` | Không | Cấp lại `accessToken` + `refreshToken` mới (rotation) | `200 OK` |
| `POST` | `/auth/logout` | Không | Thu hồi `refreshToken` hiện tại | `204 No Content` |
| `POST` | `/accounts` | JWT | Mở tài khoản (`PAYMENT` / `SAVINGS`) | `201 Created` |
| `GET` | `/accounts` | JWT | Danh sách tài khoản (offset pagination + Redis Cache-Aside) | `200 OK` |
| `GET` | `/accounts/{accountId}` | JWT | Chi tiết tài khoản & số dư (Redis Cache-Aside) | `200 OK` |
| `DELETE` | `/accounts/{accountId}` | JWT | Đóng tài khoản số dư 0 (idempotent, retry chống race) | `204 No Content` |
| `POST` | `/accounts/{accountId}/transactions` | JWT | Nạp/rút tiền (hỗ trợ `Idempotency-Key` tùy chọn + `requestHash`) | `201` mới / `200` replay |
| `GET` | `/accounts/{accountId}/transactions` | JWT | Lịch sử giao dịch (**cursor/keyset pagination**: `?limit&cursor&type&from&to`) | `200 OK` |
| `POST` | `/transfers` | JWT | Chuyển khoản nội bộ (bắt buộc `Idempotency-Key` + `requestHash`) | `201` mới / `200` replay |

Endpoint hạ tầng (ngoài `/api/v1`, không JWT, không có trong Swagger):
- `GET /health/live` (liveness), `GET /health/ready` (`200 ok`/`degraded` hoặc `503` khi DB lỗi), `GET /metrics` (Prometheus, Nginx chặn truy cập ngoài mạng nội bộ).

---

## 4. Hướng dẫn khởi chạy nhanh (Docker Compose Pha 2)

```powershell
# 1. Clone repo và tạo .env từ mẫu
git clone https://github.com/nhminhhh/SA_BankAccount_Phase2.git
cd SA_BankAccount_Phase2
if (-not (Test-Path .env)) { Copy-Item .env.example .env }

# 2. Chỉnh DB_USER, DB_PASSWORD, DB_NAME, DATABASE_URL, DOCKER_DATABASE_URL, JWT_ACCESS_SECRET trong .env
# 3. Khởi chạy 6 services (postgres, redis, migrate, auth-api, core-api, gateway)
docker compose up --build -d

# 4. Kiểm tra trạng thái & health
docker compose ps
Invoke-RestMethod http://localhost:3000/health/ready
```

- **Tùy chọn PgBouncer (khi scale ngang nhiều replica):** `docker compose -f docker-compose.yml -f docker-compose.pgbouncer.yml up -d --build`
- **Lưu ý mở Swagger UI (`/api/docs`):** `.env.example` và `docker-compose.yml` đặt `SWAGGER_ENABLED=false` theo chuẩn production. Để bật Swagger UI cần đặt `SWAGGER_ENABLED=true`; muốn xem đủ cả 11 route (bao gồm `/auth/*`) trên Swagger UI hãy chạy local (`npm run start:dev`) với `SERVICE_ROLE=all`, `SWAGGER_ENABLED=true`.
- **Dừng hệ thống:** `docker compose down` (hoặc `docker compose down -v` để xóa volume).

---

## 5. Kết quả kiểm thử tự động (CI)

Pipeline GitHub Actions (`.github/workflows/ci.yml`) chạy đầy đủ 4 tầng kiểm thử trên Node.js `24.22.0`, PostgreSQL 15 và Redis 7:
- **Unit Test & Architecture Boundary Test (`npm test`):** `50` test suites, `442` test cases passed.
- **Integration Test (`npx jest --config jest.integration.config.js --runInBand`):** `6` test suites, `61` test cases passed (PostgreSQL 15 thật, bao gồm 12 CHECK constraints và keyset micro-giây).
- **HTTP E2E Test (`npm run test:e2e`):** `14` test cases passed (PostgreSQL 15 + Redis 7 thật, gồm cả bài test ngắt Redis để kiểm chứng Circuit Breaker fallback).
- **Swagger Contract Test (`npm run test:swagger`):** `11` operations passed (kèm kiểm tra tắt Swagger ở `production`).

---

## 6. Cấu trúc thư mục dự án

```text
SA_BankAccount_Phase2/
├── .github/workflows/ci.yml              # Pipeline CI 2 jobs (build-and-unit, integration-and-e2e)
├── docker-compose.yml                    # Stack Pha 2: postgres, redis, migrate, auth-api, core-api, gateway
├── docker-compose.pgbouncer.yml          # Override tùy chọn bật PgBouncer (transaction pooling)
├── Dockerfile                            # Multi-stage build Node 24 + HEALTHCHECK (/health/ready)
├── nginx/nginx.conf                      # API Gateway: Bulkhead routing, limit_req_zone, chặn /metrics
├── infra/pgbouncer/pgbouncer.ini         # Cấu hình PgBouncer mẫu
├── prisma/
│   ├── schema.prisma                     # 5 models: User, RefreshToken, BankAccount, FinancialTransaction, Transfer
│   └── migrations/                       # 4 migrations (2 Pha 1 + 2 Pha 2: request_hash, refresh_tokens)
├── src/
│   ├── app.module.ts & main.ts           # SERVICE_ROLE routing, trust proxy, guards, middleware, Swagger
│   ├── common/                           # config, domain (Money), http, observability (JSON log + /metrics), resilience (CircuitBreaker), security
│   ├── infrastructure/                   # health (/health/live, /health/ready), prisma (pg.Pool), redis (factory + breaker)
│   └── modules/                          # identity, accounts (Redis cache-aside), money-movement (WriteQueue, Retry, Idempotency, Cursor)
├── test/                                 # unit (kèm architecture.spec.ts), integration, e2e, swagger.contract, performance (k6)
└── docs/
    ├── phase2/                           # Tài liệu kỹ thuật Pha 2 (kiến trúc, API & DB, vận hành & kiểm thử)
    ├── adr/                              # 4 Architecture Decision Records (ADR-0001 -> ADR-0004)
    ├── performance/                      # Notebook, kết quả thô và báo cáo đo tải Kaggle CPU (Pha 1 & Pha 2)
    └── project-guide/                    # Tài liệu nền Pha 1 (giữ nguyên để đối chiếu baseline)
```

---

## 7. Tài liệu kỹ thuật

### Tài liệu Pha 2 (hiện hành)
- [Mục lục tài liệu Pha 2](docs/phase2/README.md)
- [01 — Kiến trúc Pha 2 (Bulkhead, WriteQueue/Retry, Cache-Aside, Observability)](docs/phase2/01-architecture.md)
- [02 — Đặc tả 11 REST API, 5 bảng DB & 12 CHECK constraints](docs/phase2/02-api-and-database.md)
- [03 — Hướng dẫn chạy Docker Compose, Biến môi trường & Kiểm thử CI/Kaggle](docs/phase2/03-running-and-testing.md)
- [Các quyết định kiến trúc Pha 2 (`ADR-0001` → `ADR-0004`)](docs/adr/0001-auth-bulkhead-and-gateway.md)
- [Báo cáo kiểm thử tải Pha 2 — Trước/Sau & Mixed Workload](docs/performance/phase2-load-test.md)

### Tài liệu nền Pha 1 (giữ nguyên để đối chiếu baseline)
- [Giới thiệu đề tài (Pha 1)](docs/introduce.md)
- [Bộ tài liệu kỹ thuật nền Pha 1 (`docs/project-guide`)](docs/project-guide/README.md)
- [Tài liệu 9 CHECK constraints ban đầu](docs/database-check-constraints.md)
- [Hướng dẫn thử nghiệm Swagger UI (Pha 1)](docs/swagger.md)
- [Báo cáo đo tải Pha 1 trên Kaggle](docs/performance/phase1-load-test.md)
