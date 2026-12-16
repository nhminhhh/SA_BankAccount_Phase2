# Hướng dẫn chạy, cấu hình & kiểm thử — Phase 2

[Mục lục Pha 2](README.md) · [README dự án](../../README.md)

## 1. Khởi chạy bằng Docker Compose (6 services Pha 2)

[`docker-compose.yml`](../../docker-compose.yml) triển khai kiến trúc Bulkhead gồm **6 services**:
- `postgres`: PostgreSQL 15 Alpine.
- `redis`: Redis 7 Alpine (`--maxmemory 256mb --maxmemory-policy noeviction`, tắt RDB/AOF).
- `migrate`: chạy `prisma migrate deploy` một lần rồi thoát (`0`).
- `auth-api`: NestJS chạy `SERVICE_ROLE=auth` (giới hạn `1.5` CPU).
- `core-api`: NestJS chạy `SERVICE_ROLE=core` (giới hạn `2.5` CPU).
- `gateway`: Nginx 1.27 Alpine lắng nghe tại `${APP_PORT:-3000}:80`, định tuyến sang `auth-api` và `core-api`.

### Các bước khởi chạy

```powershell
# 1. Clone repo và tạo file .env từ mẫu
git clone https://github.com/nhminhhh/SA_BankAccount_Phase2.git
cd SA_BankAccount_Phase2
if (-not (Test-Path .env)) { Copy-Item .env.example .env }

# 2. Mở .env chỉnh DB_USER, DB_PASSWORD, DB_NAME, DATABASE_URL, DOCKER_DATABASE_URL, JWT_ACCESS_SECRET...
# 3. Khởi động toàn bộ hệ thống
docker compose up --build -d

# 4. Kiểm tra trạng thái (postgres, redis, auth-api, core-api healthy; migrate exited 0)
docker compose ps
```

Kiểm tra nhanh health và metrics qua Gateway:
```powershell
Invoke-RestMethod http://localhost:3000/health/live
(Invoke-RestMethod http://localhost:3000/health/ready).data
docker compose logs -f gateway auth-api core-api
```

Dừng hệ thống:
```powershell
docker compose down
# Hoặc xóa sạch volume PostgreSQL:
docker compose down -v
```

### Tùy chọn bật PgBouncer (khi scale ngang nhiều replica)
```powershell
docker compose -f docker-compose.yml -f docker-compose.pgbouncer.yml up -d --build
```
Khi chạy cùng [`docker-compose.pgbouncer.yml`](../../docker-compose.pgbouncer.yml), container `migrate` vẫn nối thẳng `postgres:5432` (vì Prisma advisory lock cần session-level), còn `auth-api` và `core-api` đi qua `pgbouncer:6432` ở chế độ `transaction` pooling.

> [!IMPORTANT]
> **Lưu ý khi mở Swagger UI (`/api/docs`):**
> 1. [`app.config.ts`](../../src/common/config/app.config.ts) ưu tiên biến `SWAGGER_ENABLED` hơn `NODE_ENV`. Trong `.env.example` và `docker-compose.yml`, `SWAGGER_ENABLED` mặc định là `false` để an toàn trên production — muốn mở Swagger UI, bạn cần đặt **`SWAGGER_ENABLED=true`**.
> 2. Trong Docker Compose Bulkhead, `gateway` chuyển `/api/docs` về `core-api` (`SERVICE_ROLE=core`, không gắn `AuthController`) nên `/api/docs` chỉ hiển thị Accounts + Money Movement. Để xem và thử đủ cả **11 endpoints** (bao gồm `/auth/*`) trên Swagger UI, hãy chạy local với `SERVICE_ROLE=all` và `SWAGGER_ENABLED=true`.

---

## 2. Khởi chạy phát triển local (Node.js 24)

Yêu cầu: **Node.js v24.x**, PostgreSQL 15 đang chạy, và Redis 7 (tùy chọn — để trống `REDIS_URL` thì cache tắt và app đọc thẳng PostgreSQL).

```powershell
npm ci
npx prisma generate
npx prisma migrate deploy
npm run start:dev
```

---

## 3. Đầy đủ biến môi trường Pha 2 ([`env.schema.ts`](../../src/common/config/env.schema.ts), [`.env.example`](../../.env.example))

Mọi biến được validate fail-fast lúc khởi động bởi `validateEnv`.

### 3.1. Cơ bản, Bảo mật, Gateway & Bulkhead

| Biến | Mặc định (code / `.env.example`) | Ý nghĩa |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` (schema) / `production` (`.env.example`, Compose) | Môi trường chạy (`development \| test \| production`) |
| `PORT` / `APP_PORT` | `3000` | Cổng nội bộ app (`PORT`) và cổng host của Gateway (`APP_PORT`) |
| `DATABASE_URL` | *(bắt buộc)* | Chuỗi kết nối PostgreSQL |
| `DOCKER_DATABASE_URL` | *(dùng trong Compose)* | Chuỗi kết nối PostgreSQL bên trong mạng Docker |
| `JWT_ACCESS_SECRET` | *(bắt buộc, >= 32 ký tự)* | Khóa ký JWT Access Token |
| `JWT_ACCESS_TTL` | `60m` | Thời hạn sống Access Token |
| `JWT_REFRESH_SECRET` | *(tùy chọn, >= 32 ký tự; fallback `JWT_ACCESS_SECRET`)* | Khóa ký JWT Refresh Token |
| `JWT_REFRESH_TTL` | `7d` | Thời hạn sống Refresh Token |
| `BCRYPT_ROUNDS` | `12` (`4..15`) | Số vòng băm Bcrypt |
| `CORS_ORIGINS` | `""` (`http://localhost:3000` trong `.env.example`) | Danh sách origin hợp lệ phân cách bởi dấu phẩy |
| `SWAGGER_ENABLED` | `undefined` (theo `NODE_ENV !== production`) / `false` (`.env.example`) | Bật/tắt Swagger UI (`true \| false`) |
| `SERVICE_ROLE` | `all` | Chế độ Bulkhead (`all \| auth \| core`) |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Cửa sổ thời gian rate limit (ms) |
| `RATE_LIMIT_MAX` | `120` | Giới hạn request chung / cửa sổ cho mỗi IP |
| `AUTH_RATE_LIMIT_MAX` | `20` | Giới hạn cho nhóm `/auth/*` (`scope: "auth"`) |

### 3.2. Concurrency & Độ tin cậy Money Movement

| Biến | Mặc định | Ý nghĩa |
| :--- | :--- | :--- |
| `DB_LOCK_TIMEOUT_MS` | `5000` | Thời gian chờ khóa `FOR UPDATE` tối đa trong transaction (`SET LOCAL lock_timeout`) |
| `DB_RETRY_MAX_ATTEMPTS` | `3` | Số lần thử lại tối đa cho lỗi DB thoáng qua (`40P01`, `40001`, `55P03`, `P2034`, `P2024`) |
| `DB_RETRY_BASE_DELAY_MS` | `50` | Thời gian backoff cơ sở giữa các lần retry (ms) |
| `DB_RETRY_MAX_DELAY_MS` | `500` | Trần backoff tối đa (ms) |
| `WRITE_QUEUE_ENABLED` | `"true"` | Bật/tắt `InProcessPartitionedWriteQueue` |
| `WRITE_QUEUE_MAX_DEPTH` | `200` | Số request tối đa trong hàng đợi của một `accountId` trước khi trả `503` |
| `WRITE_QUEUE_TIMEOUT_MS` | `15000` | Thời gian chờ tối đa trong `WriteQueue` (ms) trước khi trả `503` |
| `PGBOUNCER_DATABASE_URL` | *(tùy chọn)* | URL qua PgBouncer khi chạy kèm `docker-compose.pgbouncer.yml` |

### 3.3. Database Pool, Redis Read Cache & Observability

| Biến | Mặc định | Ý nghĩa |
| :--- | :--- | :--- |
| `DB_POOL_MAX` | `10` | Số connection tối đa của pool `pg` trong một process |
| `DB_POOL_IDLE_TIMEOUT_MS` | `10000` | Đóng connection rảnh quá thời gian này (ms) |
| `DB_POOL_CONNECTION_TIMEOUT_MS` | `5000` | Thời gian chờ lấy connection từ pool trước khi báo lỗi (ms) |
| `REDIS_URL` / `DOCKER_REDIS_URL` | *(để trống = tắt cache)* | URL Redis cho read cache `GET /accounts*` (`redis://` hoặc `rediss://`) |
| `CACHE_TTL_SECONDS` | `30` | TTL mỗi entry cache |
| `REDIS_COMMAND_TIMEOUT_MS` | `200` | Timeout mỗi lệnh Redis; quá hạn tính là lỗi cho Circuit Breaker |
| `CACHE_BREAKER_FAILURE_THRESHOLD` | `5` | Số lỗi liên tiếp để Circuit Breaker chuyển sang `OPEN` |
| `CACHE_BREAKER_RESET_TIMEOUT_MS` | `10000` | Thời gian ở trạng thái `OPEN` trước khi thử lại `HALF_OPEN` (ms) |
| `LOG_FORMAT` | `json` (production) / `text` (khác) | Định dạng log (`json \| text`) |

---

## 4. Kiểm thử 4 tầng & GitHub Actions CI

### 4.1. Chạy kiểm thử local

```powershell
# 1. Cài dependencies & sinh Prisma Client
npm ci
npx prisma generate

# 2. Type-check test, Build & Unit tests + Architecture Boundary Test (50 suites, 442 tests)
npx tsc --noEmit -p test/tsconfig.json
npm run build
npm test -- --runInBand

# 3. Swagger Contract Test (11 operations + xác minh tắt Swagger ở production)
npm run test:swagger
```

Để chạy **Integration Test** (`6` suites, `61` tests) và **HTTP E2E Test** (`14` tests) với PostgreSQL 15 + Redis 7 thật (tên database bắt buộc kết thúc bằng `_test`):

```powershell
# Bật PostgreSQL & Redis test bằng Docker
docker run --name bank-db-test -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=bank_account_test -p 55432:5432 -d postgres:15-alpine
docker run --name bank-redis-test -p 56379:6379 -d redis:7-alpine

# Áp dụng migration & chạy Integration Test
$env:DATABASE_URL = 'postgresql://postgres:postgres@localhost:55432/bank_account_test?schema=public'
npx prisma migrate deploy
npx jest --config jest.integration.config.js --runInBand

# Chạy HTTP E2E Test (kiểm tra cả Redis cache & fallback khi Redis chết)
$env:E2E_DATABASE_URL = $env:DATABASE_URL
$env:E2E_REDIS_URL = 'redis://localhost:56379'
npm run test:e2e
```

### 4.2. Pipeline CI ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml))

Chạy tự động trên mọi push (`main`, `minh`, `huong`, `an`, `phase2-integration`) và Pull Request trên Node.js `24.22.0`:
1. **`build-and-unit`:** `npm ci` → `npx prisma generate` → `npx tsc --noEmit -p test/tsconfig.json` → `npm run build` → `npm test -- --ci` → `npm run test:swagger`.
2. **`integration-and-e2e`:** dựng service `postgres:15-alpine` và `redis:7-alpine` → `npx prisma migrate deploy` → chạy toàn bộ Integration tests → chạy toàn bộ HTTP E2E tests.

---

## 5. Tái lập kiểm thử tải trên Kaggle CPU

1. Mở notebook [`docs/performance/kaggle-load-test.ipynb`](../performance/kaggle-load-test.ipynb) trên Kaggle (Accelerator: `None`, Internet: `On`).
2. Giữ `MODE = 'full'` và `REFS = {'before': 'phase1-baseline', 'after': 'main'}`.
3. Chọn **Save Version → Save & Run All (Commit)**.
4. Đối chiếu kết quả và phân tích chi tiết tại [`docs/performance/phase2-load-test.md`](../performance/phase2-load-test.md) và dữ liệu thô tại [`docs/performance/phase2-results/`](../performance/phase2-results/comparison-full.md).
