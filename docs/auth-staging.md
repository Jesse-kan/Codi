# Đăng nhập CODI trên staging

Phạm vi gồm don-hang-staging và studio-staging trên cùng tên miền, cùng dự án Supabase. Không chạy db push trên staging, không thay đổi production. Giữ phiên đang đăng nhập của quản trị viên để đối chiếu, không đăng xuất thiết bị cuối trước khi đã thử lại trên thiết bị khác.

## Trước khi gộp

1. Ghi lại cấu hình Auth hiện hành, mẫu thư, danh sách chuyển hướng và hook đang dùng. Kiểm tra chủ shop còn nhận được thư hoặc đã có mật khẩu, xác nhận email bằng chính chủ. Kiểm tra danh sách thành viên cũ trước khi tin email từng được tự xác nhận. Tài khoản cũ không đăng ký lại.
2. Dùng SQL Editor chạy riêng `supabase/migrations/20261221000200_codi_invites.sql`. Tạo bảng lời mời và các hàm. Không sửa dòng thành viên, đơn hàng hay tài khoản cũ.
3. Cấu hình Auth → Hooks → Before User Created → Postgres → public.codi_before_signup. Không thay một hook hiện có nếu chưa kết hợp điều kiện. Bật xác nhận email, giữ đăng ký bằng email sau khi đã kiểm hook. Hook giới hạn việc tạo tài khoản mới theo email có lời mời còn hạn, kể cả Google. Để vào shop còn cần mã mời và đúng tài khoản đã xác minh. Mã dùng một lần trong 24 giờ. Quyền cấp bằng mã chỉ gồm Chỉ xem, Biên tập. Thay đổi quyền thành viên cũ vẫn thực hiện ở mục Thành viên và quyền.
4. Kiểm tra dịch vụ gửi thư trước khi đổi mẫu. Với SMTP mặc định phải kiểm tra giới hạn người nhận. Nếu cần dịch vụ có phí, chờ Jesse duyệt. Trong Confirm signup và Reset password đưa `{{ .Token }}` vào thư để dùng mã, kiểm tra độ dài mã từ 6 đến 10 chữ số. Không yêu cầu bấm liên kết. Kiểm thử ở cửa sổ riêng.
5. Google Cloud OAuth loại Web, thêm URI trả về của Supabase `https://eacmockbnbtamfsxrmmc.supabase.co/auth/v1/callback`. Đặt thông tin Google trực tiếp vào Supabase Auth → Providers → Google. Trong URL Configuration thêm đúng `https://jesse-kan.github.io/Codi/don-hang-staging/auth.html` và đường dẫn cụ thể của bản thử nếu cần. Không ghi bí mật vào mã, ảnh, nhật ký hay chat. Giới hạn tài khoản thử trong Google khi phù hợp.
6. Kiểm qua bản thử được duyệt trước khi gộp. Thử người ngoài bị chặn, khôi phục email chủ shop giữ nguyên UID, Google trả đúng tài khoản, người dùng cũ và mới nhận mời đúng shop, thu hồi và thử lại. Kiểm tra lần mở tiếp theo trên thiết bị thật, gồm bản cài từ màn hình chính. Mất quyền hoặc không thấy shop phải dừng, không tự cấp quyền. Xác nhận cài đặt Meta của shop không thay đổi.

## Kiểm thử cục bộ và hoàn tác

- Chạy `npm test`, `npm run test:db` khi có Postgres và psql. Với Playwright và Chrome, chạy `CHROME_CHANNEL=chrome node scripts/e2e-auth.mjs` và `CHROME_CHANNEL=chrome node scripts/e2e-owner.mjs`. Các bài trình duyệt dùng dịch vụ giả. Chúng không chứng minh thư đến hộp thư hoặc xác thực Google thành công.
- Tắt Ghi nhớ tôi để lưu phiên theo tab. Khôi phục mật khẩu luôn dùng phiên tạm. Khi đóng tab, đăng nhập bằng mật khẩu vừa đặt nếu muốn ghi nhớ lâu hơn.
- Nếu gặp sự cố, tạm dừng đăng ký mới, giữ đăng nhập chủ shop, trả giao diện và cấu hình Auth về bản đã lưu. Tắt hook mới trước khi chạy `docs/superpowers/plans/2026-12-21-auth-rollback.sql`. Hoàn tác bỏ mã mời còn lại, giữ tài khoản và thành viên đã thêm. Không hạ quyền hàng loạt.
- Tài liệu Supabase về [hook trước khi tạo người dùng](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook), [mẫu email](https://supabase.com/docs/guides/auth/auth-email-templates), [Google](https://supabase.com/docs/guides/auth/social-login/auth-google) và [SMTP](https://supabase.com/docs/guides/auth/auth-smtp).
