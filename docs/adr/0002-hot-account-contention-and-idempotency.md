# ADR-0002: Giảm tranh chấp tài khoản nóng (Hot Account) và An toàn Idempotency

- **Trạng thái:** Accepted
- **Bối cảnh (Pha 1):** Khi 20 VU rút tiền đồng thời trên cùng 1 tài khoản, mọi request đều giữ DB connection chờ `SELECT ... FOR UPDATE`, đẩy tail latency lên **p95 = 324.30 ms**, **p99 = 582.51 ms** (gấp ~25–35x so với 1 VU). Đồng thời, `POST /transfers` chưa kiểm tra payload mismatch khi trùng `Idempotency-Key`, và nạp/rút chưa hỗ trợ `Idempotency-Key`.

## Phương án cân nhắc

1. **Giữ nguyên lock DB trực tiếp, chỉ tăng DB pool:**
   - *Nhược điểm:* Không giảm được số connection bị giữ chờ lock khi có hot account; dễ cạn connection pool khi tải cao.
2. **In-Process Partitioned Write Queue (sharded theo `accountId`) + `SET LOCAL lock_timeout` + Selective Retry:**
   - *Ưu điểm:* Tuần tự hóa các lệnh ghi cùng `accountId` ở tầng ứng dụng trước khi mở DB transaction, tránh giữ connection DB nằm chờ vô ích; các tài khoản khác nhau vẫn chạy song song. Kết hợp `lock_timeout` (5s) và retry có chọn lọc chỉ cho transient DB errors (`40P01`, `40001`, `55P03`), không bao giờ retry lỗi nghiệp vụ.
   - *Nhược điểm / Đánh đổi:* Queue in-process chỉ có tác dụng trong phạm vi 1 instance `core-api` (nếu scale ngang nhiều `core-api` replicas sẽ cần chuyển sang Redis Streams / BullMQ).
3. **Bổ sung `requestHash` (SHA-256) và `Idempotency-Key` cho nạp/rút:**
   - Trả `409 IDEMPOTENCY_KEY_CONFLICT` nếu client gửi lại cùng key nhưng khác payload (`amount`, `type`, `destinationAccountNumber`).

## Quyết định
Chọn **Phương án 2 + 3**. Khai báo thêm cấu hình `docker-compose.pgbouncer.yml` ở dạng **tùy chọn (optional)** khi hệ thống cần mở rộng nhiều replicas, thay vì bật mặc định gây phức tạp không cần thiết cho 1 instance `core-api`.
