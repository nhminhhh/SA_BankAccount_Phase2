# REST API & Cơ sở dữ liệu — Phase 2

[Mục lục Pha 2](README.md) · [README dự án](../../README.md)

## 1. Danh sách đầy đủ API (11 REST API + 3 endpoint hạ tầng)

Base URL cho nhóm API nghiệp vụ: `/api/v1`. Trừ 4 route `@Public()` trong `/auth/*` và 3 route hạ tầng, mọi endpoint yêu cầu header `Authorization: Bearer <accessToken>`. Danh tính người gọi luôn lấy từ JWT (`user.sub`).

### 1.1. 11 REST API nghiệp vụ (nằm trong Swagger contract)

| Phân hệ | Method & Endpoint | Xác thực & Rate Limit | Mô tả & Ghi chú Pha 2 | HTTP Status |
| :--- | :--- | :--- | :--- | :--- |
| **Identity** | `POST /auth/register` | Public · `10 req / 60s` (`scope: auth`) | Đăng ký tài khoản mới; bắt `P2002` khi đăng ký trùng đồng thời | `201 Created` |
| | `POST /auth/login` | Public · `20 req / 60s` (`scope: auth`) | Đăng nhập, trả `accessToken`, `refreshToken` và `user` | `200 OK` |
| | `POST /auth/refresh` | Public · `30 req / 60s` (`scope: auth`) | **Mới ở Pha 2:** cấp lại cặp token mới bằng Refresh Token Rotation | `200 OK` |
| | `POST /auth/logout` | Public · `30 req / 60s` (`scope: auth`) | **Mới ở Pha 2:** thu hồi Refresh Token hiện tại | `204 No Content` |
| **Accounts** | `POST /accounts` | JWT · `120 req / 60s` mặc định | Mở tài khoản (`PAYMENT` / `SAVINGS`), `generateAccountNumber` tránh `000000000000` | `201 Created` |
| | `GET /accounts` | JWT · `120 req / 60s` mặc định | Danh sách tài khoản (offset pagination + Redis Cache-Aside) | `200 OK` |
| | `GET /accounts/{accountId}` | JWT · `120 req / 60s` mặc định | Chi tiết tài khoản & số dư (Redis Cache-Aside + invalidation sau commit) | `200 OK` |
| | `DELETE /accounts/{accountId}` | JWT · `120 req / 60s` mặc định | Đóng tài khoản số dư 0 (idempotent, retry tối đa 3 lần chống race condition) | `204 No Content` |
| **Money Movement** | `POST /accounts/{accountId}/transactions` | JWT · `120 req / 60s` mặc định | Nạp (`CREDIT`) / Rút (`DEBIT`); **Pha 2** hỗ trợ header `Idempotency-Key` tùy chọn + `requestHash` | `201` mới / `200` replay |
| | `GET /accounts/{accountId}/transactions` | JWT · `120 req / 60s` mặc định | Sao kê theo **Cursor (keyset) pagination** (`?limit&cursor&type&from&to`) | `200 OK` |
| | `POST /transfers` | JWT · `60 req / 60s` | Chuyển khoản nội bộ; bắt buộc `Idempotency-Key`, kiểm tra `requestHash` SHA-256 | `201` mới / `200` replay |

### 1.2. 3 Endpoint hạ tầng (ngoài `/api/v1`, không JWT, không nằm trong Swagger)

| Endpoint | Mục đích | Phản hồi |
| :--- | :--- | :--- |
| `GET /health/live` | Liveness probe (không chạm DB/Redis) | `200 OK` (`status: "ok"`, `uptimeSeconds`) |
| `GET /health/ready` | Readiness probe (`SELECT 1` Postgres + `PING` Redis) | `200 OK` (`ok` hoặc `degraded` nếu chỉ Redis lỗi); `503` nếu DB lỗi hoặc app đang shutdown |
| `GET /metrics` | Prometheus text exposition format (bị Nginx chặn từ mạng ngoài) | `200 OK` (`text/plain`), không bọc JSON envelope |

---

## 2. Chi tiết thay đổi hợp đồng API ở Pha 2 so với Pha 1

1. **Refresh Token Rotation & Logout (`POST /auth/refresh`, `POST /auth/logout`):**
   - `POST /auth/login` trả thêm `data.refreshToken` bên cạnh `data.accessToken` và `data.user`.
   - `RefreshTokenDto` yêu cầu `refreshToken` là chuỗi không rỗng, tối đa `1024` ký tự.
   - `POST /auth/refresh` thu hồi token cũ một cách nguyên tử (`revokeIfActive`) và phát hành cặp `accessToken` + `refreshToken` mới. Nếu phát hiện token đã thu hồi bị dùng lại (**reuse detection**), hệ thống lập tức thu hồi **toàn bộ** refresh token đang hoạt động của user và trả `401 UNAUTHORIZED`.
2. **Idempotency & Payload Hash SHA-256 cho cả Nạp/Rút và Chuyển khoản:**
   - **Header `Idempotency-Key`:** sau trim phải dài `16–128` ký tự; thiếu (với `POST /transfers`) hoặc sai độ dài trả `400 VALIDATION_ERROR`.
   - `POST /accounts/{accountId}/transactions`: hỗ trợ `Idempotency-Key` tùy chọn. Khi có key, hệ thống băm SHA-256 payload `{ accountId, transactionType, amount, description }`.
   - `POST /transfers`: bắt buộc `Idempotency-Key`, băm SHA-256 payload `{ sourceAccountId, destinationAccountNumber, amount, description }`.
   - **Thứ tự xử lý chuẩn:** `lockForUpdate` → kiểm tra quyền sở hữu (`404` nếu không sở hữu) → kiểm tra `Idempotency-Key` (trùng hash trả `200 OK` replay kể cả khi tài khoản sau này đã `CLOSED`; lệch payload trả **`409 IDEMPOTENCY_KEY_CONFLICT`**) → kiểm tra `status === 'CLOSED'` → thực thi giao dịch (`201 Created`).
   - Trường `requestHash` chỉ lưu nội bộ DB để đối chiếu, không trả ra trong JSON response.
3. **Tách mã lỗi khi tài khoản đích đã đóng (`POST /transfers`):**
   - Tài khoản đích không tồn tại → `404 ACCOUNT_NOT_FOUND`.
   - Tài khoản đích tồn tại nhưng `status === 'CLOSED'` → **`409 ACCOUNT_NOT_ACTIVE`** (Pha 1 trả nhầm `404`).
4. **Chuẩn hóa `400 VALIDATION_ERROR`:**
   - Thay `ParseUUIDPipe` bằng `AccountIdParamsDto` (`@IsUUID('4')`) và gom kiểm tra `Idempotency-Key` vào `parseIdempotencyKeyHeader` ném `ValidationError` → mọi lỗi đầu vào đều trả `code: "VALIDATION_ERROR"` thay vì `HTTP_ERROR`.
   - `TransferMoneyDto.destinationAccountNumber` siết thêm `@MaxLength(20)` và `@Matches(/^[0-9]{1,20}$/)`.
   - `RegisterDto.fullName` được trim trước khi kiểm tra độ dài tối thiểu 2 ký tự; `Money.MAX_VND` (`999999999999999999`) được dùng thống nhất cho mở tài khoản, nạp tiền và chuyển khoản.
5. **Cursor (Keyset) Pagination cho `GET /accounts/{accountId}/transactions`:**
   - Response `pagination` đổi sang `{ limit, nextCursor, hasMore }` (không còn `page`, `total`, `totalPages`).
   - Tham số cũ `?page=` bị từ chối `400 VALIDATION_ERROR`; `cursor` sai/bị sửa bị từ chối `invalid_cursor`; `from > to` bị từ chối `from_must_not_be_after_to` trước khi query DB.
   - `GET /accounts` vẫn giữ offset pagination (`{ page, limit, total, totalPages }`) vì mỗi user có ít tài khoản, nhưng đọc qua Redis Cache-Aside.

---

## 3. Bảng mã lỗi HTTP chuẩn hóa (Phase 2)

| HTTP | `error.code` | Khi nào trả về |
| :---: | :--- | :--- |
| `400` | `VALIDATION_ERROR` | Body/query/path UUID/`Idempotency-Key` sai định dạng, vượt `MAX_VND`, gửi `?page=`, `cursor` hỏng, hoặc `from > to` |
| `400` | `SAME_ACCOUNT_TRANSFER` | Tài khoản nguồn và tài khoản đích trong `POST /transfers` trùng nhau |
| `401` | `UNAUTHORIZED` | Thiếu, sai, hết hạn `accessToken`; hoặc `refreshToken` không hợp lệ, hết hạn, đã bị thu hồi / tái sử dụng |
| `401` | `INVALID_CREDENTIALS` | Email hoặc mật khẩu không đúng khi đăng nhập |
| `404` | `ACCOUNT_NOT_FOUND` | Tài khoản không tồn tại hoặc không thuộc quyền sở hữu của người gọi |
| `409` | `EMAIL_EXISTS` | Email đã đăng ký (kể cả khi gặp race condition `P2002`) |
| `409` | `INSUFFICIENT_FUNDS` | Số dư khả dụng không đủ để rút hoặc chuyển khoản |
| `409` | `ACCOUNT_NOT_ACTIVE` | Giao dịch mới trên tài khoản nguồn hoặc tài khoản đích đã `CLOSED` |
| `409` | `ACCOUNT_HAS_BALANCE` | Đóng tài khoản khi số dư vẫn lớn hơn 0 |
| `409` | `ACCOUNT_CLOSE_CONFLICT` | Đóng tài khoản gặp tranh chấp đồng thời vượt số lần thử lại |
| `409` | `IDEMPOTENCY_KEY_CONFLICT` | Dùng lại `Idempotency-Key` nhưng payload khác với giao dịch ban đầu |
| `429` | `RATE_LIMIT_EXCEEDED` | Vượt ngưỡng giới hạn tốc độ từ Nginx Gateway hoặc `RateLimitGuard` |
| `500` | `INTERNAL_ERROR` | Lỗi ngoài dự kiến; không để lộ stack trace |
| `503` | `SERVICE_UNAVAILABLE` | Hàng đợi tài khoản nóng đầy/timeout, hết lượt retry transient DB, hoặc `/health/ready` khi PostgreSQL lỗi / app đang shutdown |

---

## 4. Thiết kế cơ sở dữ liệu Pha 2 (5 bảng & 12 CHECK constraints)

### 4.1. Sơ đồ quan hệ thực thể (5 bảng)

```mermaid
erDiagram
    USERS ||--o{ REFRESH_TOKENS : has
    USERS ||--o{ BANK_ACCOUNTS : owns
    USERS ||--o{ TRANSFERS : initiates
    BANK_ACCOUNTS ||--o{ FINANCIAL_TRANSACTIONS : records
    BANK_ACCOUNTS ||--o{ TRANSFERS : source
    BANK_ACCOUNTS ||--o{ TRANSFERS : destination
    TRANSFERS o|--o{ FINANCIAL_TRANSACTIONS : links
```

### 4.2. Các thay đổi Schema & Migration ở Pha 2

Ngoài 2 migration nền từ Pha 1 (`20261004151624_init` và `20261020000000_add_domain_check_constraints`), Pha 2 bổ sung **2 migration mới**:

1. **`20261208000000_add_idempotency_request_hash`:**
   - Bảng `transfers`: thêm cột `request_hash VARCHAR(64)` (nullable để tương thích dữ liệu cũ).
   - Bảng `financial_transactions`: thêm `idempotency_key VARCHAR(128)` (nullable), `request_hash VARCHAR(64)` (nullable), và unique index `financial_transactions_account_id_idempotency_key_key` (`uq_transaction_idempotency`) trên `(account_id, idempotency_key)`.
   - Thêm 3 ràng buộc CHECK mới (chi tiết ở bảng 4.3).
2. **`20261209000000_add_refresh_tokens`:**
   - Tạo bảng `refresh_tokens`: `token_id` (PK), `user_id` (FK → `users.user_id`, `ON DELETE CASCADE`), `token_hash VARCHAR(64)` (`UNIQUE`), `expires_at TIMESTAMPTZ`, `revoked_at TIMESTAMPTZ` (nullable), `created_at TIMESTAMPTZ`, và index `idx_refresh_tokens_user_revoked (user_id, revoked_at)`.

### 4.3. Đầy đủ 12 CHECK constraints trong PostgreSQL

| STT | Bảng | Tên constraint | Quy tắc bảo vệ | Nguồn migration |
| :-: | :--- | :--- | :--- | :--- |
| 1 | `users` | `users_email_normalized_check` | `email = lower(btrim(email))` | Pha 1 (`20261020`) |
| 2 | `bank_accounts` | `bank_accounts_balance_nonnegative_check` | `current_balance >= 0` | Pha 1 (`20261020`) |
| 3 | `bank_accounts` | `bank_accounts_currency_vnd_check` | `currency = 'VND'` | Pha 1 (`20261020`) |
| 4 | `bank_accounts` | `bank_accounts_closed_at_check` | `(status = 'CLOSED') = (closed_at IS NOT NULL)` | Pha 1 (`20261020`) |
| 5 | `financial_transactions` | `financial_transactions_amount_positive_check` | `amount > 0` | Pha 1 (`20261020`) |
| 6 | `financial_transactions` | `financial_transactions_balance_nonnegative_check` | `balance_after >= 0` | Pha 1 (`20261020`) |
| 7 | `financial_transactions` | `financial_transactions_type_reference_check` | `CREDIT` ↔ `OPENING_DEPOSIT` / `CASH_DEPOSIT` / `TRANSFER_IN`; `DEBIT` ↔ `CASH_WITHDRAWAL` / `TRANSFER_OUT` | Pha 1 (`20261020`) |
| 8 | `transfers` | `transfers_amount_positive_check` | `amount > 0` | Pha 1 (`20261020`) |
| 9 | `transfers` | `transfers_distinct_accounts_check` | `source_account_id <> destination_account_id` | Pha 1 (`20261020`) |
| 10 | `transfers` | `transfers_request_hash_format_check` | `request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'` | **Pha 2 (`20261208`)** |
| 11 | `financial_transactions` | `financial_transactions_idempotency_pair_check` | `(idempotency_key IS NULL) = (request_hash IS NULL)` | **Pha 2 (`20261208`)** |
| 12 | `financial_transactions` | `financial_transactions_request_hash_format_check` | `request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'` | **Pha 2 (`20261208`)** |

Toàn bộ 12 CHECK constraint được kiểm chứng tự động trực tiếp trên PostgreSQL trong [`test/integration/database/check-constraints.spec.ts`](../../test/integration/database/check-constraints.spec.ts).
