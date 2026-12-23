// CODI Studio -> Google Sheets: ghi lịch đăng bài vào tab "Lich_Dang" (mỗi bài một dòng, ghi lại thì cập nhật dòng cũ).
// Cách cài: xem google-apps-script/README.md. File này không chứa mã bí mật; mã nằm trong Script Properties.
var TAB = 'Lich_Dang';
var HEADERS = ['Mã bài', 'Tuyến đồ', 'Caption', 'Ảnh', 'Kênh', 'Giờ đăng', 'Trạng thái', 'Cập nhật lúc'];
var STATUS = { Scheduled: 'Đã lưu lịch', Sent: 'Đã nhắc', Published: 'Đã đăng', DeliveryUnknown: 'Cần kiểm tra' };

// Chạy MỘT lần trong trình soạn Apps Script: tạo mã bí mật và tab.
function caiDat() {
  var props = PropertiesService.getScriptProperties();
  props.setProperty('SHEET_ID', SpreadsheetApp.getActiveSpreadsheet().getId());
  if (!props.getProperty('TOKEN')) props.setProperty('TOKEN', Utilities.getUuid() + Utilities.getUuid());
  layTab_();
  console.log('Xong. Mở Cài đặt dự án > Thuộc tính tập lệnh để lấy TOKEN, dán vào Supabase.');
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    var data = JSON.parse(e.postData.contents);
    var token = PropertiesService.getScriptProperties().getProperty('TOKEN');
    if (!token || data.token !== token) return tra_({ status: 'error', code: 'bad_token' });
    if (typeof data.post_id !== 'string' || !data.post_id) return tra_({ status: 'error', code: 'bad_post' });
    locked = lock.tryLock(15000);
    if (!locked) return tra_({ status: 'error', code: 'busy' });

    var sheet = layTab_();
    var now = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm');
    var row = [data.post_id, data.tuyen_do, data.caption, data.anh_url, data.kenh, data.gio_dang,
      STATUS[data.trang_thai] || data.trang_thai, now].map(chu_);
    var last = sheet.getLastRow();
    var at = 0;
    if (last > 1) {
      var ids = sheet.getRange(2, 1, last - 1, 1).getValues();
      for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === data.post_id) { at = i + 2; break; }
    }
    sheet.getRange(at || last + 1, 1, 1, row.length).setValues([row]);
    SpreadsheetApp.flush();
    return tra_({ status: 'ok', updated: at > 0 });
  } catch (err) {
    console.error(err);
    return tra_({ status: 'error', code: 'failed' });
  } finally {
    if (locked) lock.releaseLock();
  }
}

function layTab_() {
  var ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
  var sheet = ss.getSheetByName(TAB) || ss.insertSheet(TAB);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Dấu ' ở đầu buộc Sheets coi là chữ: caption bắt đầu bằng = + - @ không thành công thức, giờ đăng giữ nguyên dạng.
function chu_(v) { return v === undefined || v === null || v === '' ? '' : "'" + String(v); }

function tra_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
