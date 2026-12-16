# Kế hoạch giai đoạn 1: Ngày đặt, hạn về và mục "Cần check"

Trạng thái: **CHỜ CHỦ REPO DUYỆT, chưa viết mã.** Người lập: Javis. Ngày: 16/12/2026.
Nguồn yêu cầu: tài liệu "Bàn giao Javis nâng cấp Codi Đơn hàng" (16/12/2026).
Phạm vi: chỉ giai đoạn 1. Giai đoạn 2 (nhắc Telegram), 3 (nhập nhanh bằng AI), 4 (hàng loạt) làm sau, mỗi giai đoạn một kế hoạch riêng.

## 1. Kết quả người dùng nhận được

- Form nhập đơn có **Ngày đặt hàng** (mặc định hôm nay theo giờ Việt Nam) và **Số ngày dự kiến về** (mặc định 9). App hiện ngay "Dự kiến về: 25/12/2026".
- Trang chủ có mục **Cần check**: nhóm **Quá hạn** rồi nhóm **Sắp đến hạn** (còn 0 đến 2 ngày).
- Trong mỗi nhóm: đơn đã cọc đứng trước đơn chờ cọc, sau đó đơn trễ nhiều ngày hơn đứng trước.
- Thẻ đơn ở danh sách hiện hạn: "Dự kiến 25/12 · còn 9 ngày", "Trễ 2 ngày" hoặc "Chưa đặt hạn".
- Đơn cũ không bị đổi gì ngoài việc có thêm nhãn "Chưa đặt hạn". Ô chữ `eta` cũ được giữ lại và đổi tên thành ghi chú.

## 2. Điều đã kiểm chứng trong mã nguồn (main, commit 0850464)

- `orders` đã có cột `eta` là chữ tự do và `created_at`. Chưa có ngày đặt hay số ngày.
- `_order_json` dùng `to_jsonb(o)`, nên cột mới tự có trong kết quả. **Không cần sửa `_order_json`** (tài liệu bàn giao đoán là cần sửa, thực tế không).
- Bản `save_order` mới nhất nằm ở `20261214000400_save_order_freeze_items.sql`. Phải thay bản này.
- `import_legacy_orders` ghi `created_at` từ đơn cũ. Mình dùng trigger điền `ordered_at` để khỏi phải viết lại hàm nhập này.
- Chỉ thành viên có quyền `owner` đọc được đơn (RLS `orders_owner_read`). Mọi truy vấn mới giữ nguyên quy tắc này.
- Link khách (`order_view.ts`) và đồng bộ Sheet (`orders_sheet.ts`) **không dùng `eta`**, nên giai đoạn này không đụng tới chúng.
- Danh sách đơn lấy tối đa 200 đơn (`ORDER_LIST_LIMIT`). Mục Cần check dùng truy vấn riêng, không bị giới hạn này.

## 3. Thiết kế

### 3.1 Cơ sở dữ liệu: migration `20261217000100_orders_deadline.sql`

Chỉ thêm và điền dữ liệu, không xóa, không đổi tên cột.

1. `orders.ordered_at date`, `orders.lead_days int check (lead_days between 1 and 120)`.
2. Điền `ordered_at` cho đơn cũ bằng `(created_at at time zone 'Asia/Ho_Chi_Minh')::date`, rồi đặt `not null`. `lead_days` của đơn cũ để trống.
3. Trigger `before insert`: nếu `ordered_at` trống thì lấy từ `created_at` theo giờ Việt Nam. Nhờ vậy nhập lại đơn cũ vẫn đúng ngày.
4. Cột sinh sẵn `due_date date generated always as (ordered_at + lead_days) stored` (trống khi `lead_days` trống).
5. Chỉ mục từng phần trên `(workspace_id, due_date)` cho đơn chưa về.
6. `_check_order_payload`: thêm kiểm tra `lead_days` từ 1 đến 120 (lỗi `INVALID_LEAD_DAYS`) và `ordered_at` là ngày hợp lệ, không ở tương lai theo giờ Việt Nam (lỗi `INVALID_ORDERED_AT`).
7. `save_order`: tạo đơn nhận `ordered_at` (mặc định hôm nay VN) và `lead_days` (mặc định 9). Sửa đơn: khóa vắng mặt thì giữ nguyên, khóa có mặt với giá trị rỗng thì xóa hạn. Hai trường này **không thuộc nhóm bị khóa khi đã có tiền** (chúng không phải điều khoản tiền). Đơn đã hoàn tất hoặc hủy vẫn bị chặn như cũ (`INVALID_STATE`). Cấp quyền chạy hàm giữ y như migration cũ.
8. Hàm đọc **một nguồn sự thật cho quy tắc hạn**:
   - `_orders_to_check(p_workspace uuid, p_today date)`: nội bộ, không kiểm quyền, giao cho `service_role`. Giai đoạn 2 (cron nhắc) sẽ gọi đúng hàm này.
   - `orders_to_check(p_workspace uuid, p_today date default hôm nay VN)`: cho app, kiểm `is_shop_owner`, gọi hàm nội bộ.
   - Quy tắc: đơn chưa về là `tracking_step < 4` và `status in ('pending','deposited')` và `due_date` có giá trị. `Quá hạn` là `p_today > due_date`. `Sắp đến hạn` là `due_date - p_today` từ 0 đến 2.
   - Trả về: id, order_code, customer_name, status, due_date, `days_late` hoặc `days_left`, `state`. Sắp xếp: nhóm Quá hạn trước, `deposited` trước `pending`, trễ nhiều ngày hơn trước, rồi theo mã đơn.
   - Không trả SĐT, địa chỉ, lợi nhuận.
9. Tập lệnh hoàn tác `2026-12-16-orders-deadline-rollback.sql` (xóa hàm mới, trigger, cột, và khôi phục bản `save_order` cũ).

### 3.2 Giao diện (`don-hang-staging/`)

- `editor.mjs`: thêm `orderedAt`, `leadDays` vào form và payload. Đơn mới: hôm nay VN và 9. Ô `eta` đổi nhãn thành "Ghi chú giao hàng".
- `view.mjs`: hàm hiển thị hạn trên thẻ đơn. Chỉ để hiển thị, quy tắc nhóm nằm ở SQL.
- `orders-api.mjs`: thêm cột mới vào `ORDER_COLUMNS`, thêm `listOrdersToCheck()` gọi RPC `orders_to_check`, thêm thông báo lỗi tiếng Việt cho hai mã lỗi mới.
- `index.html`: mục **Cần check** ở trang chủ (mục mới nằm trên "Xác nhận tiền vào"), form có hai ô mới và dòng "Dự kiến về". Một dòng nhỏ "N đơn chưa đặt hạn" để chủ shop biết còn đơn cũ chưa có hạn. Giao diện tiếng Việt, kiểm ở 390px.
- `index.html` gốc (app đang dùng thật) **không sửa**.

## 4. Kiểm thử

Chạy `npm test`, `npm run test:db`, `npm run test:fn` và thêm:

| Kiểm thử | Nội dung |
|---|---|
| `supabase/tests/80_orders_deadline.test.sql` | Đơn đặt 16/12 với 9 ngày có `due_date` 25/12. Với `p_today` 23/12 nằm trong Sắp đến hạn, với 26/12 nằm trong Quá hạn. Đơn bước 4, hoàn tất, hủy rời danh sách. Đã cọc đứng trên chờ cọc. Đơn cũ `lead_days` trống không vào danh sách. Điền ngày đặt từ `created_at` theo giờ VN (kể cả sát nửa đêm). Hai mã lỗi mới. Shop A không thấy đơn shop B. Người không phải owner và người chưa đăng nhập bị chặn. Sửa hạn khi đã có tiền vẫn được. |
| `tests/deadline.test.mjs` | Chữ hiển thị trên thẻ đơn cho các tình huống trên. |
| `tests/editor.test.mjs` | Payload có `ordered_at`, `lead_days`; đơn cũ bỏ trống hạn không bị ép giá trị. |
| `scripts/e2e-owner.mjs` | Cập nhật các kiểm tra có `eta`, thêm kiểm tra mục Cần check. |

## 5. Cách triển khai

1. Mình làm trên nhánh `javis/orders-deadline`, mở PR cho chủ repo duyệt.
2. Sau khi duyệt và merge, **chủ repo chạy migration** trên Supabase staging bằng SQL Editor (như hai lần trước). Supabase có thể hiện cảnh báo "destructive operations" vì migration có lệnh `update` điền dữ liệu. Mình sẽ kiểm bằng grep là không có `drop` hay `truncate` trước khi đưa.
3. Mình đối chiếu bằng tài khoản đọc-chỉ: cột mới có, 4 đơn hiện có đều có `ordered_at`, số đơn không đổi.
4. Trang tĩnh tự cập nhật khi merge, không cần deploy Edge Function (giai đoạn này không sửa hàm Edge nào).

## 6. Rủi ro và việc cần quyết

- **Công cụ kiểm thử trên máy chủ repo:** máy này chưa có Postgres 16 và Deno, nên `test:db` và `test:fn` chưa chạy được ở đây. Repo cũng chưa có CI. Đề xuất: cài `postgresql@16` và `deno` bằng Homebrew (miễn phí) rồi chạy. **Cần chủ repo đồng ý cài.** Nếu không cài, mình sẽ ghi rõ trong PR là phần DB chưa được chạy thử.
- Hai quyết định nhỏ cần xác nhận (nếu không phản đối, mình dùng mặc định):
  1. `lead_days` từ 1 đến 120 và `ordered_at` không được ở tương lai.
  2. Đơn hạn đúng hôm nay (còn 0 ngày) là "Sắp đến hạn", chưa phải "Quá hạn".
- Đơn cũ chưa có hạn sẽ không xuất hiện ở Cần check cho tới khi chủ shop nhập số ngày. Đây là ý định, vì không có cơ sở để đoán hạn.
- Ngoài phạm vi, ghi nhận để làm sau: ứng dụng Đơn hàng vẫn đăng nhập bằng link email (`shouldCreateUser: false`), khác với Studio đã có đăng ký bằng mật khẩu. Hiện chỉ quyền `owner` đọc được đơn, nên khi shop có nhiều chủ thì tất cả đều thấy mọi đơn.
