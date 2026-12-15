# ADR-0004: Observability, Health Endpoint Monitoring và Architecture Boundary Test

- **Trạng thái:** Accepted
- **Bối cảnh (Pha 1):** `Dockerfile` dùng trick gọi `/api/v1/accounts` chờ `401` làm healthcheck (không kiểm tra được DB); log dạng text thường; thiếu `/metrics`; chưa có test tự động kiểm tra ranh giới Clean Architecture.

## Quyết định
1. **Health Endpoint Monitoring (`/health/live`, `/health/ready`):**
   - `/health/live`: không chạm DB/Redis, trả `200` nếu process sống.
   - `/health/ready`: kiểm tra PostgreSQL (`SELECT 1`) và Redis (`PING`). Nếu PostgreSQL lỗi trả `503`; nếu chỉ Redis lỗi trả `200` kèm trạng thái `degraded` (vì API vẫn hoạt động bình thường nhờ Circuit Breaker fallback về DB).
2. **Observability:** Structured JSON logging (kèm `requestId`, `route`, redact trường nhạy cảm) và `GET /metrics` (Prometheus) được Nginx chặn truy cập từ mạng ngoài.
3. **Architecture Boundary Test (`test/unit/architecture.spec.ts`):**
   - Chạy tự động trong Jest & CI để đảm bảo tầng `domain/` và `application/` không import framework (`express`, `@prisma/client`, `ioredis`, `pg`, `bcrypt`, `jsonwebtoken`, `prom-client`).
