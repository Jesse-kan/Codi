# n8n staging branch: đơn hàng sang Google Sheet thử

Chỉ dùng cho workflow staging `404GXg5d0zjwblII` và Sheet thử `1yeJpvhEaJY5RAkr-Q4Ctn5dsj1noICeQqLjU4MXjr8M`. Không đụng workflow production hay sheet `Codi_Orders` thật.

File `staging-orders-branch.json` không chứa khóa hay credential nào.

## Cách gắn vào n8n
1. Trong Sheet thử, tạo tab mới tên `Orders`, dán dòng tiêu đề từ `orders-tab-headers.tsv` vào ô A1 (20 cột, đúng thứ tự).
2. Trong n8n tạo credential kiểu **Header Auth** tên `Codi staging orders-sync key`: Name = `x-sync-key`, Value = giá trị `ORDERS_SYNC_KEY` của staging.
3. Trong workflow staging, chọn Import from file, nạp `staging-orders-branch.json`. Gắn credential Header Auth cho node `orders-sync`, và credential Google Sheets có sẵn cho node cuối. Có thể nối nhánh này vào Schedule Trigger 15 phút hiện có thay cho node đầu.
4. Chạy tay một lần. Đổi bước của một đơn trong app, chạy lại: dòng của đơn đó phải cập nhật tại chỗ, không tạo dòng mới (khớp theo cột `Mã đơn`).

## Ghi chú kỹ thuật
- Con trỏ lưu trong static data của workflow; mỗi lần đọc lại từ `cursor - 120 giây` vì giao dịch chậm có thể commit với `updated_at` cũ hơn con trỏ. Ghi đè theo `Mã đơn` nên đọc lại không tạo trùng.
- Mỗi lần gọi trả tối đa 500 đơn. Nếu `hasMore` là true, lần chạy 15 phút sau sẽ lấy tiếp.
- Cột `SĐT` có trong sheet theo đúng bố cục `Codi_Orders` cũ; chỉ shop xem được sheet này.
- Chưa chạy thử với n8n thật vì phiên làm việc không có quyền vào n8n.
