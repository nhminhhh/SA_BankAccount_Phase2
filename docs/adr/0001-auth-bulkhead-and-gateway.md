# ADR-0001: API Gateway, Process-level Bulkhead cho Auth và Refresh Token Rotation

- **Trạng thái:** Accepted
- **Bối cảnh (Pha 1):** Trên Kaggle CPU (4 vCPU), `POST /auth/login` chạy `bcrypt` (cost 12, ~300 ms CPU/request) bão hòa ở **11.75 req/s** (~390% CPU), làm tăng p95 lên 1.64s (20 VU) – 6.76s (80 VU) và chiếm dụng CPU của toàn bộ API đọc/ghi tiền tệ. Ngoài ra, hệ thống chỉ có Access Token 60m, không thể thu hồi phiên khi lộ token/logout, và chưa có lớp Gateway/Rate Limit.

## Phương án cân nhắc

1. **Hạ `BCRYPT_ROUNDS` xuống 10 và giữ chung 1 process:**
   - *Ưu điểm:* Tăng throughput login trực tiếp (~3.8x).
   - *Nhược điểm:* Giảm chi phí băm bảo mật; khi lượng login vượt ngưỡng mới vẫn có thể kéo sập các API tiền tệ nếu chạy chung event loop / threadpool.
2. **Tách Process-level Bulkhead (`SERVICE_ROLE=auth` vs `core`) sau Nginx Gateway + Rate Limit + Refresh Token:**
   - *Ưu điểm:* Cô lập tài nguyên CPU giữa `auth-api` (1.5 vCPU trong Compose / CPU 0 trên Kaggle) và `core-api` (2.5 vCPU / CPU 1–3). Khi login bão hòa, các API tài khoản/chuyển khoản vẫn giữ nguyên năng lực xử lý. Nginx đảm nhận `X-Request-Id`, `limit_req_zone` và chặn `/metrics` từ bên ngoài. Refresh Token xoay vòng (atomic rotation) cho phép thu hồi phiên và giảm tần suất gọi `bcrypt` từ client.
   - *Nhược điểm:* Vận hành thêm 1 container (`auth-api`) và 1 reverse proxy (`nginx`).

## Quyết định
Chọn **Phương án 2** (giữ nguyên `BCRYPT_ROUNDS=12` để không đánh đổi bảo mật), đồng thời bổ sung `helmet`, CORS whitelist, tắt Swagger ở `production`, và sinh `DUMMY_HASH` đồng bộ theo `BCRYPT_ROUNDS` lúc khởi động để chống timing attack.
