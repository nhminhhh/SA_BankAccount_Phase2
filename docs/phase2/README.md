# Tài liệu kỹ thuật Pha 2 — SA Bank Account

Tài liệu trong thư mục này mô tả toàn bộ các cải tiến về **kiến trúc, bảo mật, xử lý đồng thời, dữ liệu, vận hành và kiểm thử** của hệ thống **SA Bank Account — Phase 2**, đối chiếu với bản gốc Pha 1 ([nhánh `phase1-baseline`](https://github.com/nhminhhh/SA_BankAccount_Phase2/tree/phase1-baseline), commit `335f0e6`).

## Danh mục tài liệu Pha 2

| Tài liệu | Nội dung chính | Đối tượng tham khảo |
| :--- | :--- | :--- |
| [01 — Kiến trúc Pha 2](01-architecture.md) | Nginx Gateway, Process-level Bulkhead, Write Queue/Retry/`lock_timeout`, CQRS Redis Cache-Aside + Circuit Breaker, Observability và cấu trúc `src/` thực tế | Đánh giá thiết kế, bảo vệ đồ án |
| [02 — REST API & Cơ sở dữ liệu Pha 2](02-api-and-database.md) | Đặc tả 11 REST API + 3 endpoint hạ tầng, thay đổi hợp đồng Pha 2, bảng mã lỗi đầy đủ, mô hình 5 bảng và 12 DB CHECK constraints | Tích hợp API, kiểm thử, DBA |
| [03 — Hướng dẫn chạy & Kiểm thử Pha 2](03-running-and-testing.md) | Docker Compose 6 services, PgBouncer tùy chọn, bảng đầy đủ biến môi trường, 4 tầng test CI và tái lập Kaggle CPU | Triển khai, demo, QA/CI |
| [ADR-0001: API Gateway & Auth Bulkhead](../adr/0001-auth-bulkhead-and-gateway.md) | Quyết định tách `auth-api` / `core-api`, giữ `BCRYPT_ROUNDS=12`, Nginx rate limit và Refresh Token | Phản biện kiến trúc |
| [ADR-0002: Hot Account & Idempotency](../adr/0002-hot-account-contention-and-idempotency.md) | Quyết định dùng `InProcessPartitionedWriteQueue`, `lock_timeout`, retry chọn lọc, `requestHash` SHA-256 và PgBouncer optional | Phản biện kiến trúc |
| [ADR-0003: CQRS Cache-Aside & Cursor Pagination](../adr/0003-cqrs-read-cache-and-cursor-pagination.md) | Quyết định Redis Cache-Aside, post-commit invalidation, Circuit Breaker, keyset cursor và đánh giá over-engineering | Phản biện kiến trúc |
| [ADR-0004: Observability, Health & Boundary Test](../adr/0004-observability-and-health-monitoring.md) | Quyết định `/health/live`, `/health/ready`, `/metrics` (Prometheus), JSON logging và `architecture.spec.ts` | Phản biện kiến trúc |
| [Báo cáo kiểm thử tải Pha 2](../performance/phase2-load-test.md) | Số liệu Trước/Sau trên Kaggle CPU (4 vCPU, 30 GiB RAM), Mixed Workload (20+20+20 VU) và phân tích đánh đổi | Đánh giá hiệu năng |

## Tài liệu nền Pha 1 (giữ lại để đối chiếu baseline)

- [Giới thiệu đề tài (Pha 1)](../introduce.md)
- [Bộ tài liệu kỹ thuật nền Pha 1 (`docs/project-guide`)](../project-guide/README.md)
- [Tài liệu 9 CHECK constraints ban đầu](../database-check-constraints.md)
- [Hướng dẫn thử nghiệm Swagger UI (Pha 1)](../swagger.md)
- [Báo cáo đo tải Pha 1 trên Kaggle](../performance/phase1-load-test.md)
