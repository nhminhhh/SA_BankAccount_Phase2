# ADR-0003: CQRS nhẹ (Redis Cache-Aside), Cursor Pagination và Đánh giá Over-Engineering

- **Trạng thái:** Accepted
- **Bối cảnh (Pha 1):**
  - `GET /accounts` ở Pha 1 đạt p50 = 4.27 ms, p95 = 7.40 ms, 188.60 req/s ở 20 VU — vốn đã nhanh khi chạy đơn lẻ, nhưng dùng chung Primary DB với luồng ghi có `FOR UPDATE`.
  - `GET /accounts/:id/transactions` dùng `OFFSET + COUNT(*)` sẽ chậm tuyến tính khi lịch sử giao dịch lớn.

## Phương án cân nhắc & Đánh giá Over-Engineering

1. **Redis Cache-Aside + Post-Commit Invalidation + Circuit Breaker cho `GET /accounts`:**
   - *Rủi ro over-engineering:* Với tải đọc đơn lẻ thấp (1–5 VU), thêm 1 vòng mạng tới Redis (dù miss hay hit) có thể không nhanh hơn PostgreSQL local nhiều, thậm chí làm tăng nhẹ latency khi cache miss.
   - *Lý do vẫn giữ (và cách kiểm chứng):* Trong kịch bản **Mixed Workload** (đọc + ghi `FOR UPDATE` + login chạy song song), Cache-Aside giúp luồng đọc tránh chạm Primary DB đang bận lock. Hệ thống bắt buộc phải gắn **Post-Commit Cache Invalidation** (chỉ xóa cache sau khi transaction ghi `COMMIT` thành công để không bị stale balance) và **Circuit Breaker** (Redis chết thì fallback thẳng về PostgreSQL, không làm sập API).
2. **Cursor-based (Keyset) Pagination cho `/transactions`:**
   - Dùng `(createdAt, id)` thay cho `OFFSET + COUNT(*)`, giữ thời gian truy vấn ổn định $O(\log N)$ kể cả ở trang sâu.
3. **PgBouncer (`docker-compose.pgbouncer.yml`):**
   - *Đánh giá over-engineering:* Ở quy mô hiện tại (1 `core-api` + 1 `auth-api` đã có `pg.Pool` với `DB_POOL_MAX=10`), PgBouncer là **dư thừa** nếu bật mặc định. Vì vậy giữ tách biệt trong file override `docker-compose.pgbouncer.yml` như phương án dự phòng khi scale ngang nhiều replicas.

## Quyết định
Giữ **Cache-Aside + Post-Commit Invalidation + Circuit Breaker** và **Cursor Pagination**, đối chứng hiệu quả thực tế qua kịch bản **Mixed Workload** trên Kaggle CPU; giữ **PgBouncer** ở chế độ optional.
