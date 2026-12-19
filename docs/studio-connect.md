# Xác thực tài khoản Meta trên Studio staging

Chỉ chủ shop được bắt đầu, kiểm tra, ngắt kết nối. Mỗi lần kết nối một tài khoản. Thử nghiệm giới hạn một giờ, không tự gia hạn. Kiểm tra lại chỉ đọc hồ sơ. Ngắt kết nối xóa bản lưu của CODI, để thu hồi quyền trên Meta cần dùng trang quản lý ứng dụng tương ứng. Để kết nối lại hãy nhập đúng ID hoặc tên tài khoản. Chưa tự đăng hay thay đích đăng của bài cũ. Giữ liên kết thủ công độc lập.

## Cài đặt

1. Áp riêng supabase/migrations/20261219000200_studio_connect.sql sau khi duyệt. Tránh db push trên dự án có lịch sử thủ công. Hai bảng chỉ dành cho máy chủ. Phiên xác thực dùng một lần, hết hạn sau 10 phút, phiên mới thay phiên cũ của cùng chủ và shop.
2. Cấu hình Edge Function Secrets. STUDIO_CONNECT_KEY là khóa ngẫu nhiên 32 byte mã hóa Base64, giữ riêng, không thay khi còn kết nối. Mỗi kênh cần một cặp ID và secret theo đúng sản phẩm. Facebook cần STUDIO_FB_APP_ID, STUDIO_FB_APP_SECRET và STUDIO_FB_CONFIG_ID của Facebook Login for Business kiểu User, chỉ chọn pages_show_list và pages_read_engagement. Instagram dùng Đăng nhập thống nhất, cùng STUDIO_FB_APP_ID và STUDIO_FB_APP_SECRET với Facebook. Đặt STUDIO_IG_CONFIG_ID theo cấu hình Instagram trong Meta, có quyền instagram_basic. Threads cần STUDIO_THREADS_APP_ID và STUDIO_THREADS_APP_SECRET. Threads xin threads_basic để xác thực.
3. Đặt URI hợp lệ ở từng sản phẩm là https://jesse-kan.github.io/Codi/studio-staging/connect.html . Địa chỉ này chỉ xử lý chuyển hướng đăng nhập. Việc gỡ ứng dụng và yêu cầu xóa dữ liệu cần địa chỉ xử lý phía máy chủ riêng trước khi đưa vào sử dụng. Dùng tài khoản có vai trò trên ứng dụng khi thử.
4. Triển khai riêng studio-connect trên staging, xác thực JWT bằng auth.getUser trong hàm. Đợi chủ dự án gộp và trang tĩnh cập nhật trước khi thử. Mở Cài đặt → Mạng xã hội. Thử chọn đúng và sai ID, hủy quyền, tải lại, chuyển shop, kiểm tra và ngắt. Không đăng thử nếu chưa được duyệt.
5. Hoàn tác bằng cách ngắt các tài khoản đã xác nhận, khôi phục giao diện và tắt hàm rồi chạy docs/superpowers/plans/2026-12-19-studio-connect-rollback.sql. File sẽ dừng khi còn kết nối.

## Đối chiếu

[Meta Facebook](https://www.postman.com/meta/facebook/documentation/r56bjfd/facebook-api) có cách lấy quyền Trang bằng ID trực tiếp. [Instagram](https://www.postman.com/meta/instagram/documentation/6yqw8pt/instagram-api) và [Threads](https://www.postman.com/meta/threads/documentation/dht3nzz/threads-api) có luồng cấp quyền riêng. Chưa kiểm thử thật trên Meta. Không đưa mã xác thực, khóa hoặc ảnh chụp chứa chúng vào báo lỗi.
