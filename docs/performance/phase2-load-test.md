# Báo cáo kiểm thử tải Pha 2 — So sánh Trước / Sau cải tiến

> **Trạng thái: KHUNG BÁO CÁO — CHƯA CÓ SỐ LIỆU PHA 2.**
> Mọi ô "—" chỉ được điền bằng số liệu thật lấy từ `comparison-full.md` do notebook
> `docs/performance/kaggle-load-test.ipynb` sinh ra **sau khi merge 3 nhánh** vào `phase2-integration`.
> Không điền số ước lượng.

## 1. Mục tiêu

So sánh hệ thống **trước** (`main` — baseline Pha 1) và **sau** cải tiến (`phase2-integration` = `minh` + `huong` + `an`)
trên **cùng một phiên Kaggle CPU**, với cùng kịch bản, cùng dữ liệu, cùng cách đo như Pha 1:

1. Ba luồng riêng lẻ như Pha 1: đăng nhập, xem tài khoản, rút tiền đồng thời trên một tài khoản (1 / 5 / 20 VU).
2. **Mixed Workload (mới):** 20 VU login + 20 VU xem tài khoản + 20 VU rút tiền chạy **song song** trên cùng API.
   Đây là kịch bản kiểm chứng điểm nghẽn quan trọng nhất của Pha 1: bcrypt ăn hết 4 vCPU làm chậm dây chuyền
   các API khác (mục tiêu của Bulkhead — Minh) và luồng đọc dùng chung Primary DB với luồng ghi có `FOR UPDATE`
   (mục tiêu của CQRS nhẹ + Redis Cache-Aside — An).
3. Toàn vẹn dữ liệu cho cả hai phiên bản: đối soát số dư bằng SQL trực tiếp, thử rút vượt số dư (10 thành công / 10 lỗi 409).

## 2. Môi trường

| Hạng mục | Giá trị |
| --- | --- |
| Nền tảng | Kaggle Notebook, Accelerator: None |
| Phần cứng | Intel Xeon 2.20 GHz, 4 vCPU logic, 30 GB RAM |
| Phần mềm | Node.js 24.22.0, PostgreSQL 15.x (PGDG), Redis 7.x, Grafana k6 1.3.0 |
| Ứng dụng | `NODE_ENV=production`, `BCRYPT_ROUNDS=12`, `UV_THREADPOOL_SIZE=4`, `LOG_FORMAT=json` |
| Bản `after` | `REDIS_URL=redis://127.0.0.1:6379`, `CACHE_TTL_SECONDS=30`, `DB_POOL_MAX=10` (mặc định) |
| Commit đo | — *(lấy từ `environment.json` → `sources`)* |

Ghi chú phương pháp:
- Hai phiên bản dùng **database riêng** (`bank_load_before` / `bank_load_after`), dữ liệu làm mới trước mỗi lượt, Redis `FLUSHALL` trước mỗi lượt.
- Hai phiên bản chạy **xen kẽ theo lượt lặp** (before → after, rồi after → before) để giảm sai lệch do máy nóng dần.
- Mỗi lượt 60 giây, warm-up riêng 10 giây, lặp 3 lần, lấy **median** từng chỉ số. Think time 0,1 giây/request.
- CPU đo theo PID của API **cộng các process con** (nếu Bulkhead tách `auth-api`/worker ra process riêng). 100% = 1 vCPU.
- Mixed: tách user `login` / `reader` / `writer` — luồng ghi không vô hiệu hoá cache đọc của khách hàng khác (đúng thực tế nhiều khách hàng).
- Nếu bản `after` có rate limit (nhánh `minh`), phải nới giới hạn qua `EXTRA_ENV['after']` trong notebook và ghi rõ ở đây: —

## 3. Kết quả các luồng riêng lẻ

Tham chiếu Pha 1 (đo 28/10/2026, xem [phase1-load-test.md](phase1-load-test.md)) — chỉ để đối chiếu xu hướng;
bảng so sánh chính thức dùng cột **Trước** đo lại cùng phiên với cột **Sau**.

| Kịch bản | VU | Pha 1 RPS | Trước RPS | Sau RPS | Δ RPS | Trước p95 (ms) | Sau p95 (ms) | Δ p95 | Trước CPU | Sau CPU |
| :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| Đăng nhập | 1 | 2.50 | — | — | — | — | — | — | — | — |
| | 5 | 10.86 | — | — | — | — | — | — | — | — |
| | 20 | 11.34 | — | — | — | — | — | — | — | — |
| Xem tài khoản | 1 | 9.49 | — | — | — | — | — | — | — | — |
| | 5 | 47.17 | — | — | — | — | — | — | — | — |
| | 20 | 188.60 | — | — | — | — | — | — | — | — |
| Rút tiền (1 tài khoản) | 1 | 8.88 | — | — | — | — | — | — | — | — |
| | 5 | 44.52 | — | — | — | — | — | — | — | — |
| | 20 | 99.44 | — | — | — | — | — | — | — | — |

## 4. Kết quả Mixed Workload (20 + 20 + 20 VU song song)

| Luồng trong Mixed | Trước RPS | Sau RPS | Trước p50 | Sau p50 | Trước p95 | Sau p95 | Trước p99 | Sau p99 | Lỗi Trước / Sau |
| :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| Login (20 VU) | — | — | — | — | — | — | — | — | — |
| Xem tài khoản (20 VU) | — | — | — | — | — | — | — | — | — |
| Rút tiền 1 tài khoản (20 VU) | — | — | — | — | — | — | — | — | — |
| CPU API (tổng) | — | — | | | | | | | |

## 5. Toàn vẹn dữ liệu

| Kiểm tra | Trước | Sau |
| --- | --- | --- |
| Đối soát số dư + số bút toán mọi lượt (`balance_ok`) | — | — |
| Rút vượt số dư: 201 / 409 / số dư cuối / số bút toán (mong đợi 10 / 10 / 0 / 10) | — | — |
| Số dư đọc qua API ngay sau cuộc đua = số dư trong DB (kiểm chứng invalidate cache) | — | — |

## 6. Phân tích (điền sau khi có số liệu)

Các giả thuyết cần kiểm chứng — giữ hoặc bác bỏ theo số liệu thật, không suy diễn quá dữ liệu:

1. **Đọc tài khoản (Cache-Aside):** khi cache hit, request không chạm PostgreSQL → kỳ vọng p50/p95 giảm và CPU/DB load
   giảm ở 20 VU; trong Mixed, luồng đọc ít bị ảnh hưởng bởi lock của luồng rút tiền. Đối chiếu thêm
   `cache_operations_total{result="hit"}` / `{result="miss"}` từ `/metrics` để có tỉ lệ hit thực tế.
2. **Đăng nhập (Bulkhead — Minh):** throughput login vẫn bị giới hạn bởi bcrypt cost 12 trên 4 vCPU; điều cần chứng minh là
   **các luồng khác trong Mixed không còn bị kéo chậm** khi login bão hòa.
3. **Rút tiền hot account (Hướng):** đọc tail latency p95/p99 ở 20 VU và trong Mixed.
4. Nếu chỉ số nào xấu đi, ghi rõ nguyên nhân đo được (VD: thêm round-trip Redis khi miss, log JSON, chi phí `Idempotency-Key`).

## 7. Cách tái lập

1. Tạo nhánh `phase2-integration` từ `main`, merge `minh`, `huong`, `an` (qua Pull Request), CI xanh.
2. Mở `docs/performance/kaggle-load-test.ipynb` trên Kaggle (Accelerator: None, Internet: On).
3. Kiểm tra ô khai báo: `REFS = {'before': 'main', 'after': 'phase2-integration'}`, `EXTRA_ENV`.
4. Chạy `MODE = 'smoke'` toàn bộ → đổi `MODE = 'full'` → chạy lại từ mục 9.
5. Tải ZIP, chép `comparison-full.md` vào mục 3–4 của báo cáo này, đính kèm `report-full.json`, `environment.json`.
