# Kế hoạch Cải tiến Kiến trúc & Phân công Nhóm — SA_BankAccount (Phase 2)

- **Repository làm việc:** https://github.com/nhminhhh/SA_BankAccount_Phase2
- **Nhánh gốc (Baseline Phase 1):** `main` *(giữ nguyên để làm mốc đối chiếu Trước – Sau)*
- **Nhánh thành viên:** `minh` (Minh), `huong` (Hướng), `an` (An)
- **Môi trường đánh giá cố định (Before/After):** **Kaggle Notebook (CPU only)** — Intel Xeon 2.20 GHz, **4 vCPUs logic**, **30 GB RAM**, Node.js 24.22.0, PostgreSQL 15.19, Grafana k6 v1.3.0.

---

## 1. Tóm tắt hiện trạng (Trước cải tiến — Phase 1) & Lý do cải tiến

Từ kết quả đo tải 27 lượt chính thức (76.960 requests, 0% lỗi) và đợt đo bổ sung trên Kaggle CPU (`docs/performance/phase1-load-test.md`), hệ thống đang có **3 điểm nghẽn kiến trúc** và nhiều lỗ hổng kỹ thuật/code cần xử lý:

| Bài toán / Luồng | Số liệu Trước cải tiến (Kaggle CPU) | Vấn đề cốt lõi & Lý do cần cải tiến |
| :--- | :--- | :--- |
| **1. Đăng nhập (`POST /auth/login`)**<br>*(CPU-bound)* | • Bão hòa ở **11.75 req/s** (10 → 80 VU)<br>• CPU chạm trần **387.92% – 391.19%** (~4 vCPUs)<br>• p95: **367.96 ms** (5 VU) → **1,644 ms** (20 VU) → **6,756 ms** (80 VU) | `Bcrypt` cost 12 (~300ms CPU/request) chạy chung process Node.js với toàn bộ API tài khoản/giao dịch; thiếu **Refresh Token**, **Bulkhead** và **Rate Limiting**. Khi tải login tăng đột biến, toàn bộ 4 vCPU bị chiếm hết, gây nghẽn dây chuyền sang các API khác. |
| **2. Rút tiền / Chuyển khoản đồng thời**<br>*(Lock Contention — Hot Account)* | • Ở 20 VU trên cùng 1 tài khoản: **99.44 req/s**, p50 = **44.74 ms**<br>• Tail latency tăng vọt: **p95 = 324.30 ms**, **p99 = 582.51 ms** (gấp ~25x–35x so với 1 VU) | Mọi request ghi trên cùng 1 tài khoản phải giữ DB connection để xếp hàng chờ `SELECT ... FOR UPDATE`. Ngoài ra, `TransferMoneyUseCase` chưa kiểm tra sai lệch payload khi trùng `Idempotency-Key`, và Nạp/Rút chưa hỗ trợ `Idempotency-Key`. |
| **3. Đọc tài khoản & Sao kê (`GET /accounts`)**<br>*(Read Scalability & Mixed Workload)* | • Tăng tuyến tính tốt: **9.49 → 47.17 → 188.60 req/s** (1 → 20 VU)<br>• p50 = **4.27 ms**, p95 = **7.40 ms**, CPU = **49.54%** | Truy vấn đọc đánh thẳng vào Primary DB dùng chung với luồng ghi có `FOR UPDATE`; chưa có **Cache-Aside (CQRS)** và phân trang sao kê vẫn dùng `OFFSET + COUNT(*)`. |

---

## 2. Danh sách 30 lỗ hổng & đề xuất cải tiến (từ kiến trúc đến chi tiết nhỏ nhất)

### Nhóm A — Bảo mật & Kiểm soát truy cập (*Thiết kế cho bảo mật*)
1. **Thiếu API Gateway / Gatekeeper (`Nginx` + `Rate Limit` / `WAF`):** App NestJS đang nhận request trực tiếp, chưa có lớp Gateway Offloading (TLS, `X-Request-Id`, `limit_req_zone`, WAF OWASP CRS).
2. **Thiếu Rate Limiting tầng ứng dụng (`@nestjs/throttler`):** `/auth/login`, `/auth/register`, `/transfers` dễ bị brute-force hoặc spam giao dịch làm cạn CPU.
3. **Thiếu Refresh Token & Thu hồi phiên (`/auth/refresh`, `/auth/logout`):** Chỉ có Access Token 60m, không thể revoke khi lộ token/đổi mật khẩu và buộc client login lại tốn Bcrypt.
4. **Lỗ hổng Timing Attack ở `DUMMY_HASH`:** `login.use-case.ts` hardcode `$2b$12$...`; nếu đổi `BCRYPT_ROUNDS` trong `.env` (VD: `10` hoặc `14`), thời gian xử lý email không tồn tại sẽ khác email thật.
5. **`JWT_ACCESS_SECRET` thiếu kiểm tra độ dài tối thiểu:** `env.schema.ts` mới chỉ check `@IsNotEmpty()`, chưa có `@MinLength(32)`.
6. **Thiếu `helmet()` & CORS whitelist trong `main.ts`:** Chưa bật HTTP security headers và chưa giới hạn origin cho CORS.
7. **Swagger UI mở công khai cả ở `production`:** `main.ts` gọi `setupSwagger(app)` vô điều kiện, làm lộ API schema trên môi trường production.

### Nhóm B — Hiệu năng & Chịu tải (*Thiết kế cho hiệu năng & chịu tải + DB Design Pattern*)
8. **Chưa có Bulkhead cho luồng Auth:** Tách `auth-api` (hoặc `worker_threads` pool riêng cho Bcrypt) với giới hạn CPU quota để bảo vệ các API đọc/ghi tiền tệ.
9. **Nghẽn Lock Contention trên Hot Account (`p99 = 582.51 ms`):** Cần **Queue-Based Load Leveling / Single-Writer Partitioned Queue** (BullMQ / Redis Streams chia theo `accountId`) hoặc **PgBouncer** + `SET LOCAL lock_timeout`.
10. **Thiếu CQRS nhẹ + Redis Cache-Aside cho luồng đọc:** Cache `GET /accounts` và `GET /accounts/:id` (TTL ngắn + xóa cache ngay sau khi transaction ghi commit thành công).
11. **Phân trang `OFFSET + COUNT(*)` chậm khi bảng giao dịch lớn:** `prisma-transaction-query.ts` dùng `skip` + `count()`, nên nâng cấp sang **Cursor-based (Keyset) Pagination** theo `(createdAt, id)`.
12. **Chưa cấu hình DB connection pool:** `prisma.service.ts` dùng `new PrismaPg({ connectionString })` mặc định, chưa cấu hình `max`, `idleTimeoutMillis`, `connectionTimeoutMillis`.

### Nhóm C — Độ tin cậy & Toàn vẹn dữ liệu (*Thiết kế cho độ tin cậy + DB Design Pattern*)
13. **Lỗ hổng `Idempotency-Key` không kiểm tra payload mismatch:** `TransferMoneyUseCase` trả về `200 OK` với kết quả cũ dù payload (`amount`, `destinationAccountNumber`) khác hoàn toàn. Cần lưu `requestHash` (SHA-256) và trả `409 IDEMPOTENCY_KEY_CONFLICT` nếu lệch.
14. **Nạp/Rút tiền chưa hỗ trợ `Idempotency-Key`:** `POST /accounts/:id/transactions` có thể bị trừ/cộng tiền 2 lần khi mạng lag và client retry.
15. **Thiếu Retry có chọn lọc cho lỗi thoáng qua (Transient DB Errors):** Khi gặp deadlock/serialization hoặc race condition ở `CloseAccountUseCase` (hiện throw `new Error` → 500), chưa có cơ chế retry có backoff (chỉ retry lỗi hạ tầng thoáng qua, **không** retry lỗi nghiệp vụ).
16. **Thiếu Circuit Breaker khi gọi Redis / dịch vụ ngoài:** Cần Circuit Breaker để fallback về DB hoặc fail-fast khi phụ thuộc gặp sự cố.
17. **Thiếu Health Endpoint chuẩn (`/health/live` & `/health/ready`):** `Dockerfile` đang dùng trick gọi `/api/v1/accounts` chờ `401`. Cần `/health/live` (nhẹ, không chạm DB) và `/health/ready` (`SELECT 1`).
18. **Tài khoản đích đã đóng lại trả về `404`:** `TransferMoneyUseCase` ném `AccountNotFoundError` khi `destAccount.status === 'CLOSED'` thay vì `AccountClosedError` (`409`).

### Nhóm D — Tích hợp, Quan sát & Vận hành (*Thiết kế cho tích hợp + Quality Attributes*)
19. **Mất Distributed Trace ID qua Gateway:** `request-id.middleware.ts` luôn sinh `randomUUID()` mới, bỏ qua `X-Request-Id` từ Nginx/Gateway gửi xuống.
20. **Log chưa dạng JSON & thiếu redact trường nhạy cảm:** `HttpLoggingInterceptor` log text thuần; `redactSensitive` thiếu `passwordHash`, `refreshToken`, `idempotencyKey`.
21. **Thiếu `/metrics` (Prometheus) & CI/CD (`.github/workflows`):** Chưa có endpoint metrics và pipeline chạy tự động `build`, `test`, `test:swagger` trên PR.

### Nhóm E — Lỗi nhỏ, Code Quality & Edge Cases
22. **Format lỗi 400 không nhất quán:** `ParseUUIDPipe` (`transactions.controller.ts`) và `BadRequestException` (`transfers.controller.ts`) trả `code: "HTTP_ERROR"` thay vì `VALIDATION_ERROR`.
23. **Ép kiểu nguy hiểm `as unknown as`:** `prisma-unit-of-work.ts` ép `Prisma.Decimal` thành `string` mà không gọi `.toString()`.
24. **Lặp hằng số `MAX_VND` ở 3 nơi:** Xuất hiện ở `OpenAccountUseCase`, `DepositMoneyUseCase`, `TransferMoneyUseCase` thay vì gom vào `Money` Value Object.
25. **Race condition khi Register trùng email:** `RegisterUserUseCase` check `findByEmail` rồi mới `create`; 2 request đồng thời cùng email sẽ nổ `P2002` thành lỗi `500` thay vì `409`.
26. **`RegisterDto.fullName` lọt khoảng trắng:** `" a "` qua `@MinLength(2)` rồi bị `.trim()` thành `"a"` (1 ký tự).
27. **`TransferMoneyDto.destinationAccountNumber` thiếu giới hạn:** Chỉ có `@IsString() @IsNotEmpty()`, thiếu `@MaxLength(20)` và regex định dạng số tài khoản.
28. **Không kiểm tra `from <= to` khi lọc sao kê:** Nếu `from > to`, vẫn query DB rồi trả rỗng thay vì `400`.
29. **Sinh số tài khoản có thể ra `"000000000000"`:** `randomInt(0, 1_000_000_000_000)` cho phép toàn số 0.
30. **Dead code & rác nhỏ:** Comment code thừa trong `prisma.service.ts` (dòng 50–54), typo comment trong `money.value-object.ts` (`Tđể throw RƯỚC`), thư mục `src/modules/staff-support/` toàn file `export {};` rỗng không dùng.

---

## 3. Phân công công việc cho 3 thành viên

### 1. Minh — Nhánh `minh` *(Security, Auth & API Gateway / Bulkhead)*
- **Kiến trúc chính:**
  - [x] Dựng **Nginx API Gateway** (`docker-compose.yml`, `nginx.conf`): routing `/api/v1/auth/*` và `/api/v1/*`, bật `limit_req_zone` (Rate Limiting) và forward `X-Request-Id`.
  - [x] Áp dụng **Bulkhead Pattern**: tách `auth-api` (hoặc `worker_threads` pool riêng cho Bcrypt) với giới hạn CPU quota riêng trên Kaggle để không làm nghẽn luồng giao dịch.
  - [x] Thêm **Refresh Token** + `/auth/refresh` + `/auth/logout` và `@nestjs/throttler` (`RateLimitGuard`).
- **Sửa lỗi nhỏ & bảo mật:**
  - [x] Bật `helmet()` (`securityHeadersMiddleware`), `enableCors()`, tắt Swagger khi `NODE_ENV=production` trong `main.ts`.
  - [x] Thêm `@MinLength(32)` cho `JWT_ACCESS_SECRET` trong `env.schema.ts`.
  - [x] Đồng bộ `DUMMY_HASH` theo `BCRYPT_ROUNDS`, bắt `P2002` trong `RegisterUserUseCase`, trim `fullName` trước khi validate độ dài.
  - [x] Sửa `requestIdMiddleware` ưu tiên giữ `X-Request-Id` từ Gateway; bổ sung redact `passwordHash`, `refreshToken`, `idempotencyKey`.

### 2. Hướng — Nhánh `huong` *(Money Movement, Reliability & Data Integrity)*
- **Kiến trúc chính:**
  - [x] Triển khai **Queue-Based Load Leveling / Single-Writer Partitioned Queue** (BullMQ / Redis Streams shard theo `accountId`) cho luồng ghi Hot Account **hoặc** **PgBouncer** + `SET LOCAL lock_timeout` + **Retry có chọn lọc** (chỉ retry transient DB errors với backoff, không retry lỗi nghiệp vụ).
  - [x] Thêm `requestHash` (SHA-256) vào bảng `transfers` để chặn `Idempotency-Key` sai payload (`409 IDEMPOTENCY_KEY_CONFLICT`).
  - [x] Hỗ trợ `Idempotency-Key` cho Nạp/Rút (`POST /accounts/:id/transactions`).
- **Sửa lỗi nhỏ & chất lượng code:**
  - [x] Tách `AccountClosedError` (`409`) cho tài khoản đích đã đóng trong `TransferMoneyUseCase`.
  - [x] Thay toàn bộ `as unknown as` trong `PrismaUnitOfWork` bằng mapper tường minh (`.toString()` cho `Decimal`).
  - [x] Gom `MAX_VND` vào `Money` Value Object; sửa typo comment; xóa dead code ở `prisma.service.ts`.
  - [x] Chuẩn hóa `ParseUUIDPipe` và `BadRequestException` về `ValidationError` (`VALIDATION_ERROR`).
  - [x] Validate `destinationAccountNumber` (`@MaxLength(20)`, `@Matches`), sửa `CloseAccountUseCase` không ném `new Error` thô, tránh sinh số tài khoản `"000000000000"`.

### 3. An — Nhánh `an` *(Read Performance, Observability, CI/CD & Kaggle Benchmark)*
- **Kiến trúc chính:**
  - [x] Triển khai **CQRS nhẹ + Redis Cache-Aside** cho `GET /accounts` & `GET /accounts/:id` (invalidate cache sau khi transaction ghi commit), kèm **Circuit Breaker** fallback về DB nếu Redis lỗi.
  - [x] Nâng cấp `GET /accounts/:id/transactions` sang **Cursor-based Pagination** và validate `from <= to`.
  - [x] Triển khai **Health Endpoint Monitoring**: `/health/live` (không chạm DB) và `/health/ready` (`SELECT 1`), cập nhật `Dockerfile` `HEALTHCHECK`.
- **Observability, Dọn dẹp & Đo tải Kaggle CPU:**
  - [x] Chuyển `HttpLoggingInterceptor` sang **Structured JSON Logging**, thêm `/metrics` (Prometheus) và cấu hình `pg` pool trong `PrismaService`.
  - [x] Dọn module `staff-support` rỗng, thêm GitHub Actions CI (`.github/workflows/ci.yml` chạy `build`, `test`, `test:swagger`).
  - [~] Cập nhật `docs/performance/kaggle-load-test.ipynb` bổ sung kịch bản **Mixed Workload** (20 VU Login + 20 VU Read + 20 VU Withdraw chạy song song) trên đúng cấu hình **Kaggle CPU (4 vCPU, 30 GB RAM)**, lập bảng so sánh Trước – Sau sau khi merge 3 nhánh.
    *(Notebook + kịch bản Mixed + bảng so sánh tự động đã xong; còn bước chạy `MODE='full'` trên Kaggle sau khi có `phase2-integration` và điền số liệu vào `docs/performance/phase2-load-test.md`.)*

---

## 4. Quy trình làm việc nhóm trên GitHub

```bash
# 1. Clone repo mới
git clone https://github.com/nhminhhh/SA_BankAccount_Phase2.git
cd SA_BankAccount_Phase2

# 2. Chuyển sang nhánh của mình (minh / huong / an)
git checkout <ten-nhanh>

# 3. Code, test và push lên nhánh cá nhân
npm run build && npm test && npm run test:swagger
git add .
git commit -m "feat(...): ..."
git push origin <ten-nhanh>
```

> **Lưu ý khi đánh giá Trước – Sau:** Giữ `main` nguyên vẹn làm bản **Trước cải tiến**. Tạo nhánh `phase2-integration` (hoặc merge lần lượt `minh`, `huong`, `an` qua Pull Request) rồi chạy lại toàn bộ kịch bản k6 trên **Kaggle CPU** để xuất báo cáo so sánh chính xác.
