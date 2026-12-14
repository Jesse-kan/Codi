# Codi — Đơn hàng dùng chung, quy đổi tiền tệ và link cho khách

Ngày: 2026-12-14 · Trạng thái: chờ người dùng duyệt

## 1. Mục đích và lý do

Codi là app giúp chủ shop order hàng (Taobao, 1688, Douyin…) tiết kiệm thời gian: báo giá, đổi tiền, thu cọc, theo dõi vận đơn, và đăng bài bán hàng.

Hiện có hai app tách rời trong repo `Jesse-kan/Codi`:

- **Codi — Chốt cọc & Báo giá** (`index.html`, bản đang dùng thật): tạo đơn, phiếu báo giá, mã QR VietQR, cọc 50–100%, 4 bước tiến độ, thống kê, xuất CSV, đẩy dữ liệu sang Google Sheets qua Apps Script hoặc n8n. **Toàn bộ dữ liệu nằm trong localStorage của trình duyệt. Không có đăng nhập.**
- **Codi Studio** (`studio/`, bản staging ở `studio-staging/`): kho đồ, AI viết bài, lịch đăng. Dùng Supabase (dự án staging `eacmockbnbtamfsxrmmc`, Edge Function `studio-api`), đăng nhập bằng link gửi qua email (`signInWithOtp`), có workspace và quyền owner.

Shop do **hai người cùng vận hành, ngang quyền nhau, dùng nhiều thiết bị**. Với localStorage, mỗi máy có một danh sách đơn riêng nên dữ liệu bị lệch, và ai cầm máy cũng xem được thông tin ngân hàng. Đó là lý do phải làm phần này trước khi chạy thử.

Khách hàng cần một cách đơn giản nhất có thể để xem đơn của họ: chủ shop gửi **một đường link**, khách bấm vào là xem được món hàng, tiến độ, mã vận đơn, rồi tự chọn mức cọc và lấy mã QR chuyển khoản.

## 2. Mục tiêu

1. Đơn hàng, khách hàng, cài đặt shop (ngân hàng, tỷ giá, chính sách cọc) lưu trên Supabase. Mọi thiết bị đã đăng nhập đều thấy cùng một dữ liệu.
2. Chung đăng nhập và chung workspace với Studio. Đăng nhập một lần là dùng được cả trang Đơn hàng lẫn trang Bài đăng.
3. Hai chủ shop ngang quyền: ai cũng làm được mọi thao tác, kể cả mời hoặc gỡ người khác khỏi shop.
4. Mỗi thay đổi quan trọng trên đơn đều ghi lại **ai làm, lúc nào** (nhật ký hoạt động).
5. Hai người sửa cùng một đơn cùng lúc thì không ai ghi đè mất thay đổi của người kia.
6. Quy đổi tiền tệ cho khoảng 150 loại tiền, tỷ giá tự động mỗi ngày, cho phép tự nhập để đè lên. Mỗi đơn lưu lại tỷ giá tại thời điểm tạo phiếu.
7. Link riêng cho mỗi đơn, khách không cần đăng nhập. Trên link khách xem được món, tiến độ, mã vận đơn, tự chọn cọc 50% / 70% / 100%, có mã QR VietQR đúng số tiền, có nút "Tôi đã chuyển khoản". Khi hàng về, cùng link đó hiện mã QR thanh toán phần còn lại.
8. Xác nhận tiền vào **làm tay**: khách bấm "Tôi đã chuyển khoản" thì app báo qua Telegram và hiện thẻ "Xác nhận tiền vào" trong app. Một chủ shop bấm "Đã nhận tiền" và ghi số tiền thực nhận.
9. Chuyển dữ liệu cũ một lần, từ localStorage của app đang dùng thật lên Supabase.
10. Google Sheets tiếp tục được cập nhật, chỉ để xem và đối chiếu.
11. **Sẵn sàng cho nhiều shop** (người dùng muốn sau này bán app cho các chủ shop khác):
    - Trang web không ghi cứng mã shop. Sau khi đăng nhập, app hỏi Supabase người này thuộc những shop nào. Có một shop thì vào thẳng, nhiều shop thì cho chọn, không thuộc shop nào thì báo "Tài khoản chưa thuộc shop nào".
    - Mỗi shop tự nhập chat Telegram nhận thông báo trong Cài đặt, có nút "Gửi tin thử". Bot dùng chung một bot của Codi. Thông báo của shop này không bao giờ gửi sang chat của shop khác.

## 3. Ngoài phạm vi (làm sau, thiết kế riêng)

- Tự đăng bài lên Facebook, Instagram, Threads; đẩy bài vào nháp TikTok; xin TikTok kiểm duyệt.
- Kho đồ nhận video, tách ảnh sản phẩm từ video, đăng Reels/TikTok.
- Tự động xác nhận tiền vào qua SePay hoặc Casso.
- Zalo.
- Dự án "Bán cho nhiều shop": trang tự đăng ký shop, trang quản trị, thu phí và dùng thử, Google Sheets riêng cho từng shop, điều khoản sử dụng và chính sách bảo mật (Nghị định 13/2023), xin Meta duyệt ứng dụng và TikTok kiểm duyệt cho nhiều shop.
- Tài khoản khách có đăng nhập, khách tự đặt hàng hoặc xem danh mục sản phẩm.

## 4. Không được xảy ra (dù app vẫn "chạy")

- Khách xem được đơn của khách khác, thống kê doanh thu, ghi chú nội bộ, lợi nhuận hay cài đặt shop qua link hoặc qua API.
- Đơn bị đổi trạng thái "Đã cọc" mà không có chủ shop nào xác nhận.
- Một chủ shop lưu đè thay đổi của người kia mà không được báo.
- Mất dữ liệu đơn cũ khi chuyển sang bản mới.
- Workflow n8n production và app đang dùng thật bị ảnh hưởng trong lúc làm và chạy thử trên staging.
- Phiếu cọc cũ bị tính lại số tiền vì tỷ giá thay đổi.

## 5. Ràng buộc

- Frontend là trang HTML tĩnh trên GitHub Pages (`jesse-kan.github.io/Codi/...`), dùng Tailwind CDN và supabase-js qua esm.sh, giống Studio. Không có bước build.
- Backend là Supabase: Postgres, Auth, Edge Functions và Storage. Làm trên dự án **staging** trước, production giữ nguyên.
- Mọi phân quyền phải được chặn **ở tầng dữ liệu** bằng Row Level Security. Ẩn trên giao diện là chưa đủ.
- Trang của khách không có tài khoản Supabase. Mọi truy cập của khách phải đi qua Edge Function, dùng mã trong link, và chỉ trả về đúng các trường được phép.
- Không ghi token, khóa API hay số tài khoản đầy đủ vào log hoặc mã nguồn.
- Giao diện ưu tiên điện thoại (khung 390px), phải dùng tốt cả trên máy tính.

## 6. Các cách đã cân nhắc

| Cách | Mô tả | Được | Mất |
|---|---|---|---|
| A. Gộp thành một app | Đưa toàn bộ phần đơn hàng vào trang Studio | Một link, một giao diện | Viết lại nhiều nhất; app đang dùng thật phải tạm dừng phát triển |
| **B. Hai trang, chung đăng nhập và dữ liệu (đã chọn)** | Bản staging của trang đơn hàng dùng chung Supabase và workspace với Studio, có thanh chuyển giữa Đơn hàng và Bài đăng | Ít phải viết lại; app đang dùng thật giữ nguyên đến khi chạy thử xong | Phải bảo trì hai trang |
| C. Dùng Google Sheets làm nơi lưu chung | Giữ localStorage, đồng bộ hai chiều qua Sheets | Ít thay đổi | Ghi đè khi hai người sửa cùng lúc, chậm, không có đăng nhập. **Đã loại.** |

Người dùng chọn **B**.

Cách xác nhận tiền vào: **làm tay trước** (đã chọn), tự động qua SePay hoặc Casso để sau.

## 7. Những gì người dùng đã quyết định

### 7.1 Người dùng và quyền

- Một shop là một workspace, dùng chung cơ chế workspace và lời mời qua email của Studio.
- Mọi thành viên đều là **owner**, ngang quyền nhau.
- Nhật ký hoạt động ghi lại người làm và thời điểm cho các thao tác: tạo đơn, sửa món hoặc giá, đổi bước tiến độ, thêm hoặc sửa mã vận đơn, xác nhận tiền, hủy đơn, đổi link khách.

### 7.2 Giao diện (bản chốt: màu của hướng A, bố cục của hướng B)

Mẫu: https://claude.ai/artifact/Hcj3zKUDEydNYXECwtwUbq (mục "Bản chốt — Màu A, bố cục B").

- Màu: nền trắng và `#f6f7fb`, chữ `#0f172a`, chữ phụ `#475569`, màu nhấn `#4f46e5` (đậm `#3730a3`, nhạt `#eef2ff`). Phông Be Vietnam Pro.
- Màn đầu của chủ shop là **"Hôm nay"**. Phía trên có các ô đếm việc cần làm: chờ xác nhận tiền, cần đặt hàng, bài chờ duyệt. Bên dưới là thẻ "Xác nhận tiền vào" với hai nút "Đã nhận tiền" và "Chưa thấy", rồi đến "Đơn gần đây". Nút nổi "+ Lên đơn mới".
- Thanh dưới cùng có bốn mục: Hôm nay · Đơn hàng · Bài đăng · Cài đặt. "Bài đăng" mở trang Studio.
- Trang khách gồm: phần đầu có tên shop và mã đơn; tiến độ dạng dòng thời gian dọc; ảnh các món; khối "Chị muốn cọc bao nhiêu?" với ba nút 50% / 70% / Trả hết, mã QR, số tiền, số còn lại, nội dung chuyển khoản; cuối cùng là nút "Tôi đã chuyển khoản".

### 7.3 Link cho khách

- Mỗi đơn có một mã ngẫu nhiên dài, không đoán được, tách biệt với mã đơn. Link có dạng `…/don/#<mã>`. Đặt mã sau dấu `#` để mã không bị gửi lên máy chủ GitHub Pages hay lưu vào log của họ.
- Chủ shop có nút "Gửi link cho khách" để copy sẵn tin nhắn kèm link, và nút "Đổi link" để vô hiệu link cũ.
- Trang khách chỉ hiện: tên shop, mã đơn, tên khách, các món (tên, phân loại, số lượng, ảnh, giá bán), tổng tiền, bước tiến độ, các mã vận đơn, mức cọc đã chọn, số đã trả, số còn lại, mã QR, nội dung chuyển khoản, chính sách cọc. **Không** hiện số điện thoại đầy đủ, ghi chú nội bộ, giá nhập, lợi nhuận hay tỷ giá nội bộ.
- Khách được chọn mức cọc từ 50% đến 100%, không cho nhập dưới 50%. Sau khi chủ shop đã xác nhận nhận cọc, khách không đổi được mức cọc nữa.
- Nút "Tôi đã chuyển khoản" tạo một "báo chuyển khoản" gồm số tiền khách định chuyển và thời điểm. App gửi thông báo Telegram cho shop và hiện thẻ chờ xác nhận. Thao tác này **không** tự đổi trạng thái đơn.
- Khi chuyển đơn sang bước "Về kho", app **bắt chủ shop nhập phí ship nội địa Việt Nam** (được nhập 0). Sau đó link hiện dòng "Phí ship" riêng và mã QR tất toán. Số tất toán = tổng đơn − tổng đã trả + phí ship. Đây là lựa chọn của người dùng.

### 7.4 Mã vận đơn

- Thêm vào đơn **danh sách mã vận đơn**, mỗi mã gồm: chặng (nội địa Trung, về Việt Nam, giao cho khách), mã, đơn vị vận chuyển (không bắt buộc), ghi chú.
- Khách thấy các mã này và có nút Copy.

### 7.5 Tiền tệ

- Tự động lấy tỷ giá mỗi ngày từ một nguồn tỷ giá công khai miễn phí, cho khoảng 150 loại tiền, lưu vào bảng tỷ giá trên Supabase.
- Shop có thể nhập tỷ giá riêng cho từng loại tiền để đè lên tỷ giá tự động. Ví dụ tỷ giá CNY thực trả. Khi có tỷ giá riêng thì dùng tỷ giá riêng.
- Khi tạo phiếu báo giá, đơn lưu lại loại tiền và tỷ giá đang dùng. Sửa đơn về sau thì giữ tỷ giá đã lưu, trừ khi chủ shop bấm "Cập nhật tỷ giá" cho đơn đó.
- Ô chọn tiền tệ có tìm kiếm. Các loại tiền shop hay dùng (VND, CNY, USD, JPY, KRW) nằm đầu danh sách.

### 7.6 Hai người sửa cùng lúc

- Mỗi đơn có số phiên bản. Khi lưu, nếu đơn đã bị người kia đổi kể từ lúc mở, app không lưu mà báo "Đơn vừa được <tên> cập nhật", rồi tải lại bản mới để người dùng làm lại thao tác của mình.

### 7.7 Chuyển dữ liệu cũ

- Bản staging của trang đơn hàng có nút "Chuyển đơn từ máy này", giống nút "Chuyển kho và bản nháp từ máy này" của Studio. Nút này đọc localStorage của app cũ (`STORAGE_ORDERS`, `STORAGE_SETTINGS`) và đẩy lên workspace, không tạo bản trùng khi bấm lại. Lưu ý: localStorage gắn với tên miền. Khi trang mới và trang cũ cùng nằm trên `jesse-kan.github.io` thì trang mới đọc được dữ liệu của trang cũ.
- App cũ có sẵn nút "Xuất sao lưu (.json)". Trang mới nhận được file này để nhập, dùng khi dữ liệu nằm ở máy khác hoặc trình duyệt khác.

### 7.8 Google Sheets

- Giữ các cột từ "Mã đơn" đến "Ghi chú" như Apps Script `Codi_Orders` hiện tại, chỉ thêm cột cho mã vận đơn và người cập nhật cuối.
- Việc đẩy dữ liệu sang Sheets do phía máy chủ làm (Supabase sang n8n, như Studio đang làm với tab Posts), không do trình duyệt làm nữa. Nhờ vậy Sheets luôn khớp dù sửa từ máy nào.

### 7.9 Thanh toán (đề xuất của Claude, người dùng kiểm lại khi đọc)

- **Sàn cọc 50% là bắt buộc, không có trạng thái "trả một phần" dưới 50%** (người dùng chốt).
- Một đơn có **tối đa hai lần thanh toán**: (1) **cọc** từ 50% đến 100% tổng đơn, (2) **tất toán** phần còn lại cộng phí ship. Cọc 100% thì chỉ còn tất toán phí ship, nếu có.
- Mỗi lần thanh toán ghi số tiền thực nhận, người xác nhận và thời điểm.
- Mức cọc chủ shop chọn khi lên đơn chỉ là **mức chọn sẵn** trên link. Khách được đổi trong khoảng 50–100% cho đến khi khoản cọc được xác nhận.
- Khi xác nhận cọc, app **không cho lưu số tiền dưới 50%** tổng đơn. Nếu khách chuyển thiếu, app hiện số còn thiếu để đạt 50% và nút copy tin nhắn nhờ khách chuyển thêm. Đơn vẫn ở "Chờ cọc". Khi khách chuyển bù, chủ shop xác nhận **tổng số đã nhận** thành một khoản cọc duy nhất.
- Xác nhận cọc thành công thì đơn chuyển "Đã cọc".
- Khi tổng tiền đã xác nhận **≥ số phải trả** (tổng đơn + phí ship) thì app gợi ý chuyển sang "Hoàn tất". Chủ shop bấm xác nhận.
- Sau khi đã có lần trả được xác nhận, nút "Cập nhật tỷ giá" bị khóa, để số tiền khách đã thấy không bao giờ thay đổi.

### 7.10 Quyền trong workspace (đề xuất của Claude)

- Mọi thành viên mới được tạo với quyền owner. Vai trò `viewer` hiện có của Studio giữ nguyên, trang Đơn hàng không dùng đến.
- Không cho gỡ owner cuối cùng của shop.
- Chủ shop đọc và ghi đơn trực tiếp qua các bảng có RLS. Trang khách chỉ đi qua một Edge Function công khai.
- Thông báo "khách báo đã chuyển khoản" gửi vào cùng chat Telegram `STUDIO_TELEGRAM_CHAT`. Chừng nào chưa có token mới thì thông báo này được coi là phần không bắt buộc, chỉ cần thẻ trong app chạy đúng.

## 8. Phần để người xây dựng tự quyết

- Tên bảng, cột, hàm và cách tổ chức mã, miễn là tuân thủ mục 4 và mục 5.
- Nguồn tỷ giá công khai cụ thể và giờ chạy lấy tỷ giá hằng ngày.
- Đường dẫn của trang khách và của bản staging trang đơn hàng trong repo.
- Nội dung tin nhắn mẫu khi gửi link cho khách.
- Dùng Supabase Realtime hay tải lại định kỳ để cập nhật danh sách khi người kia sửa.
- Có tách mã giao diện dùng chung giữa trang Đơn hàng và trang Studio hay không.

## 9. Việc dở dang cần biết

- Telegram: token trong `STUDIO_TELEGRAM_TOKEN` đang bị Telegram từ chối. Cần token mới thì thông báo "khách báo đã chuyển khoản" mới gửi được.
- GitHub Pages: lượt deploy cho commit 5abe9aa đang kẹt ở hàng chờ. Phiên làm việc hiện tại chưa có quyền ghi vào repo.
- Phạm vi của bản thiết kế này dừng ở **bản staging chạy thử được**. Việc đưa lên production (dự án Supabase production, chuyển dữ liệu lần cuối, thay đường dẫn trang, tắt app cũ) sẽ có kế hoạch riêng sau khi chạy thử xong. Lần chuyển dữ liệu trên staging là lần thử.
- Sheets khi chạy thử: dùng workflow n8n staging và Google Sheet thử nghiệm đã có (thêm tab mới cho đơn hàng). Không dùng sheet `Codi_Orders` thật.
- Người xây dựng cần chạy được SQL và triển khai Edge Function trên Supabase staging. Có thể dùng Supabase CLI với quyền phù hợp, hoặc lập kế hoạch thành các bước để người dùng dán SQL vào Dashboard.
- Mã của `studio-api` và lược đồ cơ sở dữ liệu Supabase không có trong repo. Phải đọc từ Supabase Dashboard trước khi mở rộng.
