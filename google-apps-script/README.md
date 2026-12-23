# Lịch đăng CODI Studio sang Google Sheets

Thay cầu nối n8n cũ. `studio-api` ghi vào tab `Lich_Dang` ngay khi lưu lịch, đổi giờ hoặc xác nhận đã đăng; `studio-tick` chạy mỗi phút để ghi bù khi lỗi.

1. Mở Google Sheet cần dùng, chọn **Tiện ích mở rộng > Apps Script**.
2. Xóa mã mẫu, dán toàn bộ `studio-lich-dang.gs`, bấm Lưu.
3. Chọn hàm `caiDat`, bấm **Chạy**, cấp quyền cho chính tài khoản của mình.
4. **Triển khai > Tùy chọn triển khai mới > Ứng dụng web**: Thực thi bằng "Tôi", Người có quyền truy cập "Bất kỳ ai". Chép link kết thúc bằng `/exec`.
5. **Cài đặt dự án > Thuộc tính tập lệnh**: chép giá trị `TOKEN`.
6. Supabase (codi-studio-staging) **Edge Functions > Secrets**: `STUDIO_SHEETS_URL` = link `/exec`, `STUDIO_SHEETS_TOKEN` = `TOKEN`.

"Bất kỳ ai" nghĩa là ai có link cũng gọi được, nhưng thiếu đúng `TOKEN` thì không ghi được gì. Không gửi link và TOKEN qua chat.
Sửa mã Apps Script về sau: **Quản lý các tùy chọn triển khai > Sửa > Phiên bản mới**, để link không đổi.
Đồng bộ một chiều: sửa trong Sheet không đổi lịch trong app.
