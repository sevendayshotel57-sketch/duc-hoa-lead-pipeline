# Duc Hoa Lead Pipeline

Hệ thống web full-stack thu thập `@gmail.com` của nhân sự (ưu tiên Quản lý `P1_MANAGER`, mở rộng Nhân viên văn phòng `P2_OFFICE`) thuộc các doanh nghiệp trong các Khu công nghiệp (KCN) tại khu vực **Đức Hòa, Long An** theo kiến trúc **API toàn trình 4 tầng**:

1. **Tầng 1 (Google Maps via Serper):** Quét danh sách doanh nghiệp theo cụm KCN và từ khóa ngành, chuẩn hóa tên công ty, tùy chọn quét nhẹ website lấy tên tiếng Anh & Gmail công khai.
2. **Tầng 2 (LinkedIn Discovery không cần đăng nhập):** Truy tìm hồ sơ qua Serper Google X-Ray (theo từng công ty & vét theo tên KCN) và tùy chọn SignalHire Search API, lọc tự động chức danh loại trừ (`Intern`, `Công nhân`, `Tài xế`, `LinkedIn Member`...).
3. **Tầng 3 (Dry-run & SignalHire Batch Enrichment + Idempotent Webhook):** Bắt buộc xem bảng thống kê Dry-run và tick xác nhận trước khi gửi lô tối đa 100 hồ sơ/request; khóa giao dịch `IN_PROGRESS` chống trừ credit 2 lần; nhận Webhook bất đồng bộ `<100ms` chống trùng theo `Request-Id`.
4. **Tầng 4 (Xác thực Gmail & Xuất Excel/CSV):** Kiểm tra hộp thư sống qua MillionVerifier (`VALID` / `CATCH_ALL` / `INVALID`) và xuất `.xlsx` / `.csv` (có UTF-8 BOM cho Excel Windows).

---

## 1. Cài đặt môi trường & Khởi chạy Local

Yêu cầu: Node.js >= 20, npm.

```bash
# 1. Cài đặt thư viện
npm install

# 2. Tạo file biến môi trường từ mẫu (mặc định bật MOCK_EXTERNAL_APIS="true")
cp .env.example .env

# 3. Sinh Prisma Client và khởi tạo SQLite (prisma/dev.db)
npx prisma generate
npx prisma db push

# 4. Chạy ứng dụng ở chế độ phát triển
npm run dev
```

Mở trình duyệt tại `http://localhost:3000`.

> **Chuyển sang PostgreSQL / Supabase:** Chỉ cần sửa `provider = "postgresql"` trong `prisma/schema.prisma`, cập nhật `DATABASE_URL` trong `.env`, sau đó chạy lại `npx prisma generate && npx prisma db push`.

---

## 2. Chạy thử toàn trình với chế độ Mock Sandbox (`MOCK_EXTERNAL_APIS="true"`)

Mặc định trong `.env`, `MOCK_EXTERNAL_APIS="true"` giúp bạn kiểm tra trọn vẹn cả 4 tầng mà **không tốn 1 credit nào**:

1. Tại tab **1. Điều khiển KCN**: chọn KCN (ví dụ nút **Chọn Pilot (Tân Đức & Xuyên Á)**) -> bấm **Chạy Tầng 1: Quét Google Maps** -> bấm **Chạy Tầng 2: Tìm hồ sơ LinkedIn**.
2. Chuyển sang tab **2. Duyệt lô Dry-run**: xem số dư Mock Credit, thống kê P1/P2 theo từng KCN, chọn tối đa 100 hồ sơ -> tick ô xác nhận -> bấm **Xác nhận gửi Tầng 3 (SignalHire Enrich)**. Sau khoảng 1 giây, hệ thống tự gọi nội bộ `/api/webhooks/mock-callback` để mô phỏng callback SignalHire.
3. Chuyển sang tab **3. Danh sách Gmail**: bấm **Xác thực Gmail chưa kiểm tra (Tầng 4)**, lọc Gmail sống (`VALID`), bấm **Xuất Excel** hoặc **Xuất CSV**.
4. Chuyển sang tab **4. Jobs & Rollback**: theo dõi `EnrichmentJob`, `WebhookEvent`, và thử **Xem trước Rollback** / hoàn tác một `run_id` mẫu (các hồ sơ `ENRICHED` luôn được bảo toàn tuyệt đối).

Chạy bộ kiểm thử tự động:

```bash
npm run test:pipeline
```

---

## 3. Cấu hình Webhook SignalHire khi chạy thực tế (`MOCK_EXTERNAL_APIS="false"`)

SignalHire trả kết quả làm giàu qua HTTP Webhook (`callbackUrl`), nên máy chủ nhận callback phải có URL HTTPS công khai (SignalHire không gọi được vào `http://localhost:3000`).

### Cách A: Dùng Cloudflare Tunnel (khuyên dùng khi chạy từ máy local)

```bash
# Cài cloudflared, sau đó trỏ tunnel tới port 3000
cloudflared tunnel --url http://localhost:3000
```

Sao chép domain HTTPS do Cloudflare cấp (ví dụ `https://abc-xyz.trycloudflare.com`) vào biến `APP_BASE_URL` trong `.env`.

### Cách B: Dùng ngrok

```bash
ngrok http 3000
```

Cập nhật `APP_BASE_URL="https://<subdomain>.ngrok-free.app"` trong `.env`.

### Cách C: Triển khai lên Vercel / VPS có HTTPS

Trỏ `APP_BASE_URL` về domain chính thức (ví dụ `https://duchoa-leads.vercel.app`) và dùng PostgreSQL/Supabase cho `DATABASE_URL`.

---

## 4. Checklist kiểm tra an toàn trước khi duyệt lô Credit thật

Trước khi đổi `MOCK_EXTERNAL_APIS="false"`, hãy kiểm tra đủ các mục sau:

- [ ] Đã điền đúng `SERPER_API_KEY`, `SIGNALHIRE_API_KEY`, `MILLIONVERIFIER_API_KEY`.
- [ ] Đã đặt `SIGNALHIRE_WEBHOOK_SECRET` là chuỗi ngẫu nhiên mạnh.
- [ ] Đã kiểm tra `APP_BASE_URL` trỏ đúng URL HTTPS công khai và endpoint `/api/webhooks/signalhire` truy cập được từ bên ngoài.
- [ ] Đã đặt ngưỡng bảo vệ `MIN_CREDITS_THRESHOLD` phù hợp (mặc định `10`).
- [ ] Bấm nút **Làm mới** bên cạnh badge **Credit SignalHire** trên giao diện để xác nhận số dư thực tế.
- [ ] Khi chạy Pilot thật lần đầu cho **KCN Tân Đức** & **KCN Xuyên Á**, ưu tiên lọc **Chỉ chọn toàn bộ P1** ở bảng Dry-run và test lô nhỏ (10-20 hồ sơ) trước khi gửi lô 100 hồ sơ.
"# duc-hoa-lead-pipeline" 
"# duc-hoa-lead-pipeline" 
