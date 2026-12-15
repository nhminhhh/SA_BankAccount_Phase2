# Báo cáo kiểm thử tải Pha 2 — So sánh Trước / Sau cải tiến

> **Trạng thái: ĐÃ HOÀN TẤT ĐO ĐẠC THỰC TẾ TRÊN KAGGLE CPU**
> Notebook thực thi: [Kaggle CPU Benchmark (Version 2)](https://www.kaggle.com/code/nhatminhnguyenn/notebook1be64766f5) · Dữ liệu gốc lưu tại [`docs/performance/phase2-results/`](./phase2-results/) (`72/72` lượt chạy hoàn tất, `balance_ok = true`, `error_threshold_pass = true`).

## 1. Mục tiêu

So sánh hệ thống **trước** (`phase1-baseline`, commit `335f0e6`) và **sau** cải tiến (`main`, commit `c724cf4`) trên **cùng một phiên Kaggle CPU**, với cùng kịch bản, cùng dữ liệu, cùng cấu hình `BCRYPT_ROUNDS=12`:

1. Ba luồng riêng lẻ như Pha 1: đăng nhập (`login`), xem danh sách tài khoản (`list`), rút tiền đồng thời trên một tài khoản nóng (`debit`) ở các mức `1 / 5 / 20 VU`.
2. **Mixed Workload (20 + 20 + 20 VU song song):** 20 VU `login` + 20 VU `read` + 20 VU `withdraw` chạy **đồng thời** để kiểm chứng khả năng cô lập tải của **Process-level Bulkhead** (`auth-api` trên CPU 0 vs `core-api` trên CPU 1–3) và **CQRS + Redis Cache-Aside** khi `bcrypt` bão hòa CPU.
3. Toàn vẹn dữ liệu: đối soát số dư + bút toán trong PostgreSQL sau mọi lượt chạy, thử 20 request rút tiền đồng thời vượt số dư (`10` thành công `201`, `10` từ chối `409 INSUFFICIENT_FUNDS`), và kiểm tra số dư đọc qua API ngay sau cuộc đua khớp DB.

## 2. Môi trường & Phương pháp đo

| Hạng mục | Giá trị thực tế (`environment.json`) |
| --- | --- |
| Nền tảng | Kaggle Notebook, Accelerator: None |
| Phần cứng | AMD EPYC 7B12 (x86_64), **4 vCPU** (`cpuset.cpus.effective: 0-3`), **30 GiB RAM** (`32,212,254,720` bytes) |
| Phần mềm | Node.js `v24.22.0`, PostgreSQL `15.20`, Redis `7.0.15`, Grafana k6 `v1.3.0` |
| Cấu hình chung | `NODE_ENV=production`, `BCRYPT_ROUNDS=12`, `UV_THREADPOOL_SIZE=4`, `LOG_FORMAT=json` |
| Bản `before` (`335f0e6a2b`) | 1 process `SERVICE_ROLE=all` trên cổng `3000` (4 vCPU dùng chung) |
| Bản `after` (`c724cf4bba`) | Bulkhead 2 process: `auth-api` (`SERVICE_ROLE=auth`, cổng `3001`, `taskset -c 0` — 1 vCPU) + `core-api` (`SERVICE_ROLE=core`, cổng `3000`, `taskset -c 1,2,3` — 3 vCPU); `REDIS_URL=redis://127.0.0.1:6379`, `CACHE_TTL_SECONDS=30`, `RATE_LIMIT_MAX=1000000`, `AUTH_RATE_LIMIT_MAX=1000000` |

Ghi chú phương pháp:
- Hai phiên bản dùng database riêng (`bank_load_before` / `bank_load_after`), truncate & seed mới trước mỗi lượt, `redis-cli flushall` trước mỗi lượt.
- Chạy xen kẽ theo lượt lặp (`before -> after` ở lặp lẻ, `after -> before` ở lặp chẵn) để triệt tiêu sai lệch nhiệt/hệ thống.
- Mỗi lượt gồm `10s` warm-up + `60s` đo chính thức, lặp `3` lần, lấy **median**. Think time `0.1s`/request.
- `EXTRA_ENV['after']` nới `RATE_LIMIT_MAX` và `AUTH_RATE_LIMIT_MAX` lên `1000000` để đo trần throughput thực tế thay vì đo lỗi `429`.

## 3. Kết quả các luồng riêng lẻ

*(Số liệu trung vị 3 lượt đo; `api_cpu_avg_pct` là tổng CPU của `core-api` + `auth-api`, `100% = 1 vCPU`)*

| Kịch bản | VU | Trước RPS | Sau RPS | Δ RPS | Trước p50 (ms) | Sau p50 (ms) | Trước p95 (ms) | Sau p95 (ms) | Trước p99 (ms) | Sau p99 (ms) | Δ p99 | Trước CPU | Sau CPU |
| :--- | :-: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `login` | 1 | 2.92 | 2.87 | -1.7% | 241.95 | 247.65 | 243.71 | 251.27 | 246.02 | 254.28 | +3.4% | 69.56% | 69.72% |
| `login` | 5 | 13.73 | 4.15 | -69.8% | 262.33 | 1,046.26 | 277.10 | 1,292.35 | 299.80 | 1,390.64 | +363.9% | 346.76% | 99.96% |
| `login` | 20 | 15.50 | 4.40 | -71.6% | 1,206.57 | 4,771.07 | 1,248.90 | 4,849.63 | 1,277.81 | 4,910.90 | +284.3% | 388.12% | 99.50% |
| `list` | 1 | 9.60 | 9.65 | +0.5% | 2.93 | 2.44 | 3.46 | 3.18 | 4.11 | 4.78 | +16.3% | 2.70% | 3.85% |
| `list` | 5 | 47.78 | 47.47 | -0.6% | 3.66 | 4.46 | 5.10 | 5.69 | 7.21 | 10.04 | +39.3% | 9.48% | 6.82% |
| `list` | 20 | 191.17 | 184.42 | -3.5% | 3.47 | 7.07 | 6.13 | 11.75 | 11.54 | 14.86 | +28.8% | 31.13% | 21.07% |
| `debit` | 1 | 9.03 | 8.92 | -1.2% | 9.22 | 10.74 | 11.01 | 13.70 | 13.62 | 16.66 | +22.3% | 5.26% | 7.82% |
| `debit` | 5 | 45.53 | 44.68 | -1.9% | 8.49 | 10.50 | 11.87 | 14.50 | 16.49 | 19.97 | +21.1% | 18.92% | 25.34% |
| `debit` | 20 | 148.87 | 112.77 | -24.2% | 23.41 | 76.46 | 88.76 | 95.93 | 171.67 | 107.20 | **-37.6%** | 61.47% | 59.80% |

## 4. Kết quả Mixed Workload (20 + 20 + 20 VU song song)

| Luồng trong Mixed | Trước RPS | Sau RPS | Δ RPS | Trước p50 (ms) | Sau p50 (ms) | Δ p50 | Trước p95 (ms) | Sau p95 (ms) | Δ p95 | Trước p99 (ms) | Sau p99 (ms) | Δ p99 | Lỗi Trước / Sau |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| `mixed-login` (20 VU) | 12.50 | 4.20 | -66.4% | 1,517.31 | 4,983.41 | +228.4% | 1,715.23 | 5,067.92 | +195.5% | 1,789.41 | 5,106.95 | +185.4% | 0% / 0% |
| `mixed-read` (20 VU) | 123.95 | **185.88** | **+50.0%** | 58.37 | **5.96** | **-89.8%** | 95.49 | **12.53** | **-86.9%** | 122.26 | **17.22** | **-85.9%** | 0% / 0% |
| `mixed-withdraw` (20 VU) | 69.37 | **100.88** | **+45.4%** | 126.72 | **96.80** | **-23.6%** | 458.63 | **123.07** | **-73.2%** | 652.45 | **150.25** | **-77.0%** | 0% / 0% |
| **CPU API (tổng)** | — | — | — | — | — | — | — | — | — | — | — | — | **356.61% → 163.65% (-54.1%)** |

## 5. Toàn vẹn dữ liệu (`report-full.json` & `race-full.json`)

| Kiểm tra | Trước | Sau |
| --- | --- | --- |
| Đối soát số dư + số bút toán mọi lượt (`balance_ok`) | `true` (`36/36` lượt) | `true` (`36/36` lượt) |
| Rút vượt số dư (20 request đồng thời trên số dư `100.000`): `201` / `409` / `final_balance` / `debit_entries` | `10` / `10` / `"0"` / `10` | `10` / `10` / `"0"` / `10` |
| Số dư đọc qua API ngay sau cuộc đua (`api_balance`) | `"0"` | `"0"` *(khớp DB 100%, cache invalidate đúng)* |

## 6. Phân tích kết quả & Đánh đổi kiến trúc (Trade-offs)

1. **Hiệu quả rõ rệt nhất nằm ở Mixed Workload (Bulkhead + Cache-Aside):**
   - Trong bản `before`, khi `login` chạy song song ở 20 VU, `bcrypt` cost 12 chiếm gần hết 4 vCPU (tổng CPU API `356.61%`), kéo `mixed-read` tụt xuống `123.95 req/s` (`p95 = 95.49 ms`) và `mixed-withdraw` tụt xuống `69.37 req/s` (`p95 = 458.63 ms`, `p99 = 652.45 ms`).
   - Ở bản `after`, khi cô lập `auth-api` vào 1 vCPU (`taskset -c 0`) và giữ 3 vCPU cho `core-api` kết hợp Redis Cache-Aside:
     - **`mixed-read` tăng +50.0% throughput (`123.95 → 185.88 req/s`)** và **giảm 86.9% p95 (`95.49 → 12.53 ms`)**, gần như đạt ngang hiệu năng lúc chạy đơn lẻ (`184.42 req/s`).
     - **`mixed-withdraw` tăng +45.4% throughput (`69.37 → 100.88 req/s`)** và **giảm 73.2% p95 (`458.63 → 123.07 ms`), giảm 77.0% p99 (`652.45 → 150.25 ms`)**.
2. **Đánh đổi của Bulkhead trên `login`:**
   - Do cố định giữ nguyên `BCRYPT_ROUNDS=12` (không hạ bảo mật) và ghim `auth-api` vào 1 vCPU, trần throughput của riêng `login` giảm từ `15.50 → 4.40 req/s` (`CPU: 388.12% → 99.50%`). Trong môi trường thực tế, kết hợp cùng **Refresh Token** sẽ giảm mạnh nhu cầu gọi `login` lặp lại, còn khi cần tăng tải login chỉ cần scale ngang container `auth-api` mà không đụng `core-api`.
3. **Đánh giá trung thực luồng `list` và `debit` khi chạy đơn lẻ:**
   - **`list` đơn lẻ:** Ở 1 VU, p50 giảm `2.93 → 2.44 ms (-16.7%)`, CPU ở 20 VU giảm `31.13% → 21.07% (-32.3%)`. Tuy nhiên ở 20 VU đơn lẻ, p95 tăng nhẹ `6.13 → 11.75 ms` do thêm chi phí JSON logging + Redis network round-trip + `core-api` chỉ chạy trên 3 vCPU thay vì 4 vCPU. Điều này khẳng định: Redis Cache không giúp `GET /accounts` nhanh hơn đáng kể khi DB đang rảnh, nhưng **cực kỳ giá trị trong Mixed Workload** khi Primary DB đang chịu tải ghi `FOR UPDATE`.
   - **`debit` 20 VU trên 1 tài khoản nóng:** **Tail latency p99 giảm 37.6% (`171.67 → 107.20 ms`)** nhờ `InProcessPartitionedWriteQueue` điều tiết thứ tự vào DB, tránh tranh chấp khóa đột biến. Tuy nhiên RPS giảm `148.87 → 112.77 req/s (-24.2%)` và p50 tăng `23.41 → 76.46 ms` do chi phí tuần tự hóa trên queue in-process, ghi `Idempotency-Key` và xóa cache sau commit.

## 7. Ánh xạ Quality Attributes & Hướng phát triển

| Thay đổi kiến trúc | Quality Attribute mục tiêu | Bằng chứng / Chỉ số kiểm chứng |
| :--- | :--- | :--- |
| **Process-level Bulkhead** (`auth-api` vs `core-api`) + Nginx Gateway | **Availability & Latency** (cô lập lỗi/quá tải CPU) | Trong Mixed Workload, `mixed-read` tăng `+50.0%` RPS (`p95: 95.49 → 12.53 ms`), `mixed-withdraw` tăng `+45.4%` RPS (`p95: 458.63 → 123.07 ms`) dù `login` đang bão hòa ở CPU 0. |
| **CQRS nhẹ + Redis Cache-Aside** + Circuit Breaker | **Throughput & Latency** (nhánh đọc khi DB đang chịu lock) + **Availability** (fallback DB khi Redis lỗi) | `mixed-read` đạt `185.88 req/s`, `p95 = 12.53 ms`; E2E test xác nhận Redis ngắt kết nối vẫn phục vụ bình thường từ PostgreSQL. |
| **Partitioned Write Queue** + `lock_timeout` + Selective Retry | **Latency (Tail) & Data Integrity** | `debit` 20 VU: `p99` giảm `-37.6%` (`171.67 → 107.20 ms`); `72/72` lượt chạy đối soát `balance_ok = true`. |
| **Architecture Boundary Test** (`architecture.spec.ts`) + CI | **Maintainability & Security** | `50` unit suites (`442` tests) + `6` integration suites (`61` tests) + `14` E2E tests pass 100%, không phụ thuộc chéo tầng `domain`/`application`. |

**Hướng phát triển tiếp theo (không áp dụng lúc này để tránh over-engineering):**
- **Push / Event-driven (WebSocket/SSE + Transactional Outbox + Message Broker):** Hiện tại các thao tác chuyển khoản và nạp/rút đều trả kết quả đồng bộ qua REST API nên chưa cần Message Broker hay WebSocket/SSE. Nếu mở rộng tính năng thông báo biến động số dư realtime cho ứng dụng mobile/web hoặc gửi email/biên lai bất đồng bộ, có thể tách sự kiện qua **Transactional Outbox + RabbitMQ/Kafka** và đẩy về client qua **SSE/WebSocket** thay vì client polling.
- **Distributed Write Queue:** Khi scale ngang nhiều replica `core-api`, chuyển `InProcessPartitionedWriteQueue` sang Redis Streams hoặc BullMQ shard theo `accountId` và bật cấu hình `docker-compose.pgbouncer.yml`.

## 8. Cách tái lập

1. Mở [`docs/performance/kaggle-load-test.ipynb`](./kaggle-load-test.ipynb) trên Kaggle (Accelerator: `None`, Internet: `On`).
2. Giữ `MODE = 'full'`, `REFS = {'before': 'phase1-baseline', 'after': 'main'}`.
3. Chạy `Save Version -> Save & Run All (Commit)`.
