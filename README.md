# SA Bank Account — Phase 2 (Cải tiến Kiến trúc & Hiệu năng)

Dự án môn học **Kiến trúc Phần mềm** — Pha 2 cải tiến từ bản gốc [`HUY-TD16/SA_BankAccount`](https://github.com/HUY-TD16/SA_BankAccount) (nhánh baseline [`phase1-baseline`](../../tree/phase1-baseline)), tập trung giải quyết các điểm nghẽn khi tải hỗn hợp, bảo mật, độ tin cậy giao dịch và khả năng quan sát hệ thống.

## Tóm tắt cải tiến Pha 2 & Kết quả đo trên Kaggle CPU

| Mảng cải tiến | Thay đổi chính | Lý do / Tài liệu |
| :--- | :--- | :--- |
| **Bảo mật & Cô lập CPU Auth** | Nginx API Gateway (`limit_req_zone`, `X-Request-Id`), Process-level Bulkhead (`SERVICE_ROLE=auth\|core`), Refresh Token rotation, `helmet`, tắt Swagger ở `production`, đồng bộ `DUMMY_HASH` theo `BCRYPT_ROUNDS` | [ADR-0001](docs/adr/0001-auth-bulkhead-and-gateway.md) |
| **Tài khoản nóng & Idempotency** | `InProcessPartitionedWriteQueue` (sharded theo `accountId`), `lock_timeout`, retry chọn lọc transient DB errors, `requestHash` SHA-256 (`409`) cho cả chuyển khoản và nạp/rút, fix ép kiểu `Decimal -> string` | [ADR-0002](docs/adr/0002-hot-account-contention-and-idempotency.md) |
| **Đọc & Phân trang sao kê** | CQRS nhẹ + Redis Cache-Aside (invalidate sau khi `COMMIT` thành công) + Circuit Breaker fallback về PostgreSQL; nâng cấp lịch sử giao dịch sang Cursor Pagination | [ADR-0003](docs/adr/0003-cqrs-read-cache-and-cursor-pagination.md) |
| **Quan sát & Kiểm chứng** | `/health/live`, `/health/ready`, `/metrics` (Prometheus), JSON logging, Architecture Boundary Test (`test/unit/architecture.spec.ts`), GitHub Actions CI | [ADR-0004](docs/adr/0004-observability-and-health-monitoring.md) |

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

Hệ thống backend cung cấp RESTful API quản lý vòng đời tài khoản ngân hàng và các giao dịch tài chính nội bộ bao gồm đăng ký, đăng nhập, mở tài khoản, nạp tiền, rút tiền, chuyển khoản và truy vấn sao kê.

Mục tiêu trọng tâm của dự án là giải quyết triệt để các bài toán kỹ thuật đặc thù trong ngành ngân hàng: **đảm bảo tính toàn vẹn số dư**, **chống rút quá số dư**, **triệt tiêu deadlock khi chuyển tiền đồng thời**, và **chống trừ tiền trùng lặp**.

## 1. Bài toán nghiệp vụ và tính năng

Trong một hệ thống ngân hàng thực tế, thách thức kỹ thuật lớn nhất không phải là các thao tác CRUD thông thường, mà là bài toán **xử lý đồng thời** và **tính đúng đắn của dữ liệu tài chính**:
– Hai yêu cầu rút tiền diễn ra cùng một thời điểm không được phép làm âm tài khoản.  
– Chuyển tiền giữa 2 tài khoản phải đảm bảo tính nguyên tử: nếu trừ tài khoản gửi thành công nhưng cộng tài khoản nhận bị lỗi, toàn bộ giao dịch phải được rollback ngay lập tức.  
– Hai người dùng chuyển tiền chéo nhau tại cùng một thời điểm không được gây bế tắc trong cơ sở dữ liệu.  
– Mạng lag khiến client gửi lại yêu cầu chuyển tiền nhiều lần tuyệt đối không được trừ tiền 2 lần.  

### Các chức năng chính

| Phân hệ | Chức năng | Mô tả chi tiết |
| :--- | :--- | :--- |
| **Xác thực** | Đăng ký và đăng nhập | Đăng ký tài khoản bằng email, mật khẩu băm Bcrypt chi phí 12, cấp phát JWT Access Token. |
| **Tài khoản** | Mở tài khoản | Hỗ trợ loại tài khoản `PAYMENT` (thanh toán) và `SAVINGS` (tiết kiệm) với số dư khởi tạo. |
| | Xem thông tin | Tra cứu danh sách tài khoản thuộc quyền sở hữu hoặc xem chi tiết số dư một tài khoản. |
| | Đóng tài khoản | Đóng tài khoản khi số dư đúng bằng 0, lưu vết lịch sử vĩnh viễn. |
| **Giao dịch** | Nạp tiền | Ghi nhận tăng số dư và ghi sổ cái giao dịch với mã tham chiếu `CASH_DEPOSIT`. |
| | Rút tiền | Kiểm tra số dư khả dụng, trừ tiền và ghi sổ cái `CASH_WITHDRAWAL` để chặn rút quá số dư. |
| | Chuyển khoản | Chuyển tiền nội bộ nguyên tử giữa 2 tài khoản kèm mã chống trùng lặp `Idempotency-Key`. |
| | Lịch sử giao dịch | Tra cứu biến động số dư theo tài khoản, hỗ trợ phân trang và lọc theo thời gian hoặc loại giao dịch. |

*Phạm vi thử nghiệm:* Hệ thống hoạt động trong môi trường mô phỏng nội bộ với đơn vị tiền tệ tiêu chuẩn là **VND**.

## 2. Công nghệ sử dụng

Nhóm lựa chọn các công nghệ hiện đại, ổn định và có khả năng kiểm soát chặt chẽ transaction:

– **Ngôn ngữ và nền tảng:** TypeScript, Node.js v24 LTS.  
– **Framework backend:** NestJS 12 trên nền Express, tận dụng cơ chế Dependency Injection, Middleware, Guard, Interceptor và Exception Filter toàn cục.  
– **Cơ sở dữ liệu:** PostgreSQL 15, hỗ trợ mạnh mẽ ACID transactions, khóa dòng `SELECT ... FOR UPDATE` và các ràng buộc CHECK constraint.  
– **ORM và quản lý migration:** Prisma 7, quản lý schema, tự động generate client type-safe và điều phối transaction.  
– **Xác thực và bảo mật:** JSON Web Token cho xác thực phi trạng thái, `bcrypt` băm mật khẩu, `class-validator` và `class-transformer` kiểm soát chặt đầu vào.  
– **Tài liệu API:** Swagger UI và OpenAPI 3.0 tự động phát sinh tại `/api/docs`.  
– **Đóng gói và triển khai:** Docker và Docker Compose v2.  
– **Kiểm thử:** Jest cho kiểm thử tự động và Grafana k6 cho kiểm thử tải trên máy chủ độc lập.  

## 3. Kiến trúc hệ thống và cơ chế an toàn dữ liệu

### Mô hình modular monolith kết hợp Clean Architecture và Hexagonal Architecture

Dự án áp dụng mô hình **Modular Monolith**: toàn bộ hệ thống chạy trong một ứng dụng NestJS duy nhất nhưng được chia tách ranh giới module rõ ràng (`identity`, `accounts`, `money-movement`). Lựa chọn này giúp hệ thống đơn giản trong việc triển khai và tối ưu hiệu năng do dùng chung transaction trực tiếp, tránh được sự phức tạp không cần thiết của Microservices ở quy mô đồ án.

Bên trong từng module, nhóm áp dụng kiến trúc phân tầng Clean Architecture và Hexagonal Architecture:
1. **Domain Layer:** Chứa Entities (`BankAccount`, `User`), Value Object `Money` và các ngoại lệ nghiệp vụ. Hoàn toàn độc lập, không phụ thuộc vào framework bên ngoài.
2. **Application Layer:** Chứa Use Cases thực thi nghiệp vụ và các Port định nghĩa hợp đồng giao tiếp.
3. **Infrastructure Layer:** Chứa các Adapter hiện thực hóa các Port như Prisma repositories, Bcrypt hasher, JWT service.
4. **Presentation Layer:** Controllers và DTO tiếp nhận HTTP request, validate dữ liệu và trả về phản hồi chuẩn.

```mermaid
flowchart TD
    Client[Client / Swagger UI] --> Presentation[Presentation Layer: Controllers & DTOs]
    Presentation --> Application[Application Layer: Use Cases]
    Application --> Domain[Domain Layer: Entities & Money Value Object]
    Application --> Ports[Application Ports: Interfaces]
    Adapters[Infrastructure Adapters: Prisma, Bcrypt, JWT] -. Implements .-> Ports
    Adapters --> Database[(PostgreSQL Database)]
```

### 5 cơ chế cốt lõi đảm bảo an toàn tiền tệ

1. **Khóa dòng dữ liệu:**
   Khi nạp, rút hoặc chuyển tiền, hệ thống sử dụng khóa dòng `SELECT ... FOR UPDATE` trực tiếp trong transaction. Các giao dịch cạnh tranh trên cùng một tài khoản sẽ phải xếp hàng tuần tự, loại bỏ hoàn toàn hiện tượng dirty read hay race condition.
2. **Sắp xếp thứ tự khóa để triệt tiêu deadlock:**
   Trong use case chuyển khoản giữa tài khoản A và B, hệ thống so sánh UUID và luôn khóa tài khoản có UUID nhỏ hơn trước. Dù client gọi A chuyển sang B hay B chuyển sang A đồng thời, cả 2 tiến trình đều xin khóa theo cùng một thứ tự, triệt tiêu hoàn toàn khả năng xảy ra deadlock.
3. **Bảo toàn tính nguyên tử qua Unit of Work:**
   Một lệnh chuyển tiền gồm 5 thao tác: khóa 2 tài khoản, trừ tiền nguồn, cộng tiền đích, tạo bản ghi `transfers`, và tạo 2 dòng sao kê đối ứng trong `financial_transactions`. Toàn bộ 5 thao tác này nằm trong cùng một khối `tx.$transaction`. Bất kỳ lỗi nào xảy ra đều khiến toàn bộ thay đổi rollback về trạng thái ban đầu.
4. **Cơ chế Idempotency chống trừ tiền 2 lần:**
   Mỗi yêu cầu chuyển tiền bắt buộc phải kèm header `Idempotency-Key`. Hệ thống sử dụng ràng buộc duy nhất trên cặp `(source_account_id, idempotency_key)` trong bảng `transfers`. Nếu client bị rớt mạng và gửi lại cùng key, hệ thống nhận diện đây là lệnh phát lại, trả về kết quả cũ mà không trừ tiền lần thứ hai.
5. **Đảm bảo độ chính xác số học tuyệt đối:**
   Hệ thống không sử dụng kiểu dữ liệu số thực của JavaScript để tránh sai số làm tròn. Toàn bộ tính toán tiền tệ được bọc trong Value Object `Money` sử dụng `bigint` cho số nguyên VND, truyền qua HTTP API dưới dạng chuỗi `string`, và lưu trữ trong PostgreSQL bằng kiểu `DECIMAL(18, 0)`.

## 4. Danh sách REST API chính

Base URL: `http://localhost:3000/api/v1`  
Tất cả các endpoint (trừ Register/Login) đều yêu cầu Header: `Authorization: Bearer <access_token>`.

| Phương thức | Endpoint | Yêu cầu JWT | Mô tả chức năng | HTTP Status |
| :--- | :--- | :---: | :--- | :---: |
| `POST` | `/auth/register` | Không | Đăng ký người dùng mới | `201 Created` |
| `POST` | `/auth/login` | Không | Đăng nhập lấy JWT access token | `200 OK` |
| `POST` | `/accounts` | Có | Mở tài khoản ngân hàng mới | `201 Created` |
| `GET` | `/accounts` | Có | Xem danh sách tài khoản của người dùng với phân trang | `200 OK` |
| `GET` | `/accounts/{accountId}` | Có | Xem thông tin chi tiết và số dư một tài khoản | `200 OK` |
| `DELETE` | `/accounts/{accountId}` | Có | Đóng tài khoản khi số dư bằng 0 | `204 No Content` |
| `POST` | `/accounts/{accountId}/transactions` | Có | Nạp tiền hoặc rút tiền | `201 Created` |
| `GET` | `/accounts/{accountId}/transactions` | Có | Xem lịch sử giao dịch sao kê (cursor pagination: `?limit&cursor`) | `200 OK` |
| `POST` | `/transfers` | Có | Chuyển khoản nội bộ kèm header Idempotency-Key | `201` mới / `200` gửi lại |

Endpoint hạ tầng (ngoài `/api/v1`, không cần JWT, không có trong Swagger): `GET /health/live`, `GET /health/ready` (503 khi DB lỗi), `GET /metrics` (Prometheus).

### Quy ước định dạng phản hồi

Mọi API thành công đều trả về cấu trúc thống nhất:
```json
{
  "success": true,
  "data": { ... },
  "meta": { "requestId": "1b6be851-86bf-4fc0-9e80-0208088f8e69" }
}
```

Khi có lỗi, hệ thống không bao giờ để lộ stack trace ra ngoài:
```json
{
  "success": false,
  "error": {
    "code": "INSUFFICIENT_FUNDS",
    "message": "Số dư tài khoản không đủ"
  },
  "meta": { "requestId": "1b6be851-86bf-4fc0-9e80-0208088f8e69" }
}
```

## 5. Hướng dẫn cài đặt và khởi chạy nhanh

### Yêu cầu môi trường
– Đã cài đặt **Git** và **Docker** hỗ trợ Compose v2.  

### Các bước khởi chạy bằng Docker

1. **Clone repository và chuẩn bị file cấu hình:**
   ```powershell
   git clone https://github.com/nhminhhh/SA_BankAccount_Phase2.git
   cd SA_BankAccount_Phase2
   if (-not (Test-Path .env)) { Copy-Item .env.example .env }
   ```

2. **Cấu hình môi trường:**
   Mở file `.env` và kiểm tra các biến cơ bản:
   ```env
   DB_USER=khanhNguyenHong2311
   DB_PASSWORD=az1978bl
   DB_NAME=bank_account
   DB_PORT=5434
   DATABASE_URL="postgresql://khanhNguyenHong2311:az1978bl@localhost:5434/bank_account?schema=public"
   DOCKER_DATABASE_URL="postgresql://khanhNguyenHong2311:az1978bl@postgres:5432/bank_account?schema=public"
   APP_PORT=3000
   NODE_ENV=development
   JWT_ACCESS_SECRET=khoa_bi_mat_jwt_cho_do_an_kien_truc_phan_mem_2026
   JWT_ACCESS_TTL=60m
   BCRYPT_ROUNDS=12
   ```

3. **Khởi chạy hệ thống bằng Docker Compose:**
   ```powershell
   docker compose up --build -d
   ```

4. **Trải nghiệm và kiểm thử trên Swagger UI:**
   – Mở trình duyệt truy cập: **`http://localhost:3000/api/docs`**  
   – Đăng ký tài khoản $\rightarrow$ Đăng nhập lấy `accessToken`.  
   – Bấm nút **Authorize** ở góc trên bên phải Swagger, dán token vào để thực hiện các thao tác mở tài khoản, nạp rút tiền và chuyển khoản.  

5. **Dừng hệ thống:**
   ```powershell
   docker compose down
   ```

## 6. Kết quả kiểm thử tự động

Dự án được kiểm thử nhiều tầng trong CI (`.github/workflows/ci.yml`):
– **Unit Test & Architecture Boundary Test:** `50` test suites, `442` test cases passed (`npm test`).  
– **Integration Test (PostgreSQL 15 thật):** `6` test suites, `61` test cases passed (`npx jest --config jest.integration.config.js --runInBand`).  
– **HTTP E2E Test (PostgreSQL 15 + Redis 7 thật):** `14` test cases passed (`npm run test:e2e`).  
– **Swagger Contract Test:** `11` operations passed (`npm run test:swagger`).  

Chi tiết số liệu và phân tích đo tải Trước/Sau trên Kaggle CPU xem tại [Báo cáo kiểm thử tải Pha 2](docs/performance/phase2-load-test.md).

## 7. Cấu trúc thư mục mã nguồn

```text
SA_BankAccount_Phase2/
├── src/
│   ├── app.module.ts                   # Module gốc cấu hình hệ thống
│   ├── main.ts                         # Điểm khởi chạy ứng dụng
│   ├── common/                         # Tầng dùng chung xuyên suốt các module
│   │   ├── config/                     # Quản lý biến môi trường
│   │   ├── domain/                     # Value Object Money, AppError chuẩn hóa
│   │   ├── http/                       # Exception filter, interceptors, pipes, Swagger
│   │   ├── security/                   # Guards, decorators, ports xác thực
│   │   ├── observability/              # Logger (JSON), MetricsService + GET /metrics
│   │   └── resilience/                 # Circuit Breaker dùng chung
│   ├── infrastructure/
│   │   ├── prisma/                     # Prisma Client + pg pool có giới hạn
│   │   ├── redis/                      # Redis client + breaker (read cache, tuỳ chọn)
│   │   └── health/                     # GET /health/live, /health/ready
│   └── modules/                        # Các bounded context nghiệp vụ
│       ├── identity/                   # Phân hệ quản lý người dùng & xác thực
│       ├── accounts/                   # Phân hệ quản lý tài khoản & số dư
│       └── money-movement/             # Phân hệ điều phối nạp, rút, chuyển khoản
├── prisma/
│   ├── schema.prisma                   # Định nghĩa Data Model PostgreSQL
│   └── migrations/                     # Lịch sử các bản migration SQL
├── test/                               # Bộ test suites
└── docs/                               # Tài liệu hướng dẫn chuyên sâu đồ án
    ├── project-guide/                  # Hướng dẫn chi tiết kiến trúc & vận hành
    └── performance/                    # Chi tiết báo cáo đo tải Kaggle CPU
```

## 8. Tài liệu kỹ thuật chi tiết

Để tìm hiểu sâu hơn về từng khía cạnh kỹ thuật của đồ án, mời Thầy Cô và các bạn tham khảo các tài liệu chuyên đề:
– [Hướng dẫn kiến trúc phân tầng và Port/Adapter](docs/project-guide/01-architecture.md)  
– [Thiết kế cơ sở dữ liệu và ràng buộc toàn vẹn](docs/project-guide/02-database.md)  
– [Đặc tả chi tiết hợp đồng REST API](docs/project-guide/03-api.md)  
– [Quy tắc nghiệp vụ và vòng đời tài khoản](docs/project-guide/04-business-rules.md)  
– [Hướng dẫn chạy dự án và demo](docs/project-guide/05-running.md)  
– [Hướng dẫn thực thi các bộ kiểm thử](docs/project-guide/06-testing.md)  
– [Phân tích 9 tình huống xung đột đồng thời và cách xử lý](docs/project-guide/08-problem-scenarios.md)  
– [Báo cáo chi tiết đo tải k6 trên Kaggle](docs/performance/phase1-load-test.md)  
– [Kế hoạch & phân tích 30 lỗ hổng Pha 2](docs/phase2-improvement-plan.md)  
– [Các quyết định kiến trúc Pha 2 (ADR-0001 → ADR-0004)](docs/adr/0001-auth-bulkhead-and-gateway.md)  
– [Báo cáo đo tải Pha 2 — Trước/Sau và Mixed Workload](docs/performance/phase2-load-test.md)  
