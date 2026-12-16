// Studio AI: validation of what Claude returns (image analysis, generated posts) and of the inputs we accept.
// Runs the same module the Edge Function imports. Nothing here calls the real Anthropic API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ANALYZE_SYSTEM, CHANNELS, claudeFailure, cleanAnalysis, cleanDetails, cleanPosts, cleanProducts,
  generateInstructions, imageUrl, parseModelJson,
} from '../supabase/functions/_shared/studio_ai.mjs';

const good = {
  ten_mon: 'Áo khoác bomber kaki', tuyen_do: 'Tuyến Cafe Cuối Tuần', mau: 'Rêu', chat_lieu: 'Kaki', kieu_dang: 'Form rộng',
  mo_ta_ngan: 'Áo khoác kaki màu rêu.', gia_tren_anh: { so_tien: 85, tien_te: 'CNY' },
  caption_goi_y: 'Mới về.', kenh_goi_y: ['IG', 'Threads'],
};

test('cleanAnalysis keeps a good answer and a price that is clearly in the image', () => {
  const a = cleanAnalysis(good);
  assert.equal(a.ten_mon, 'Áo khoác bomber kaki');
  assert.deepEqual(a.gia_tren_anh, { so_tien: 85, tien_te: 'CNY' });
  assert.deepEqual(a.kenh_goi_y, ['IG', 'Threads']);
  assert.equal(a.tuyen_do, 'Tuyến Cafe Cuối Tuần');
});

test('cleanAnalysis never keeps a half price: amount without currency, or currency without amount, becomes null', () => {
  const none = { so_tien: null, tien_te: null };
  for (const price of [
    { so_tien: 85, tien_te: null }, { so_tien: 85, tien_te: 'EUR' }, { so_tien: null, tien_te: 'CNY' },
    { so_tien: 0, tien_te: 'CNY' }, { so_tien: -5, tien_te: 'CNY' }, { so_tien: 'abc', tien_te: 'CNY' },
    { so_tien: Infinity, tien_te: 'CNY' }, { so_tien: 1e12, tien_te: 'VND' }, { so_tien: NaN, tien_te: 'CNY' },
    null, 'giá 85', [], undefined,
  ]) {
    assert.deepEqual(cleanAnalysis({ ...good, gia_tren_anh: price }).gia_tren_anh, none, JSON.stringify(price));
  }
  assert.deepEqual(cleanAnalysis({ ...good, gia_tren_anh: { so_tien: '85', tien_te: 'cny' } }).gia_tren_anh, { so_tien: 85, tien_te: 'CNY' });
  assert.deepEqual(cleanAnalysis({ ...good, gia_tren_anh: { so_tien: 129000, tien_te: 'VND' } }).gia_tren_anh, { so_tien: 129000, tien_te: 'VND' });
});

test('cleanAnalysis filters channels, maps an unknown line to "Chưa phân loại", and clips long text', () => {
  const a = cleanAnalysis({ ...good, kenh_goi_y: ['IG', 'TikTok', 'IG', 7, 'FB'], tuyen_do: 'Tuyến Lạ', ten_mon: 'x'.repeat(500),
    mo_ta_ngan: 'y'.repeat(5000), caption_goi_y: 'z'.repeat(5000) });
  assert.deepEqual(a.kenh_goi_y, ['IG', 'FB']);
  assert.equal(a.tuyen_do, 'Chưa phân loại');
  assert.equal(a.ten_mon.length, 120);
  assert.equal(a.mo_ta_ngan.length, 400);
  assert.equal(a.caption_goi_y.length, 1000);
  assert.deepEqual(cleanAnalysis({ ...good, kenh_goi_y: 'Threads' }).kenh_goi_y, ['Threads']);
  assert.deepEqual(cleanAnalysis({ ...good, kenh_goi_y: { a: 1 } }).kenh_goi_y, []);
});

test('cleanAnalysis rejects answers with nothing usable and non-object input', () => {
  for (const bad of [null, undefined, 'text', 5, [], {}, { ten_mon: 3, mo_ta_ngan: {} }, { gia_tren_anh: { so_tien: 5, tien_te: 'CNY' } }]) {
    assert.equal(cleanAnalysis(bad), null, JSON.stringify(bad));
  }
  const fields = Object.keys(cleanAnalysis({ ten_mon: 'A' })).sort();
  assert.deepEqual(fields, ['caption_goi_y', 'chat_lieu', 'gia_tren_anh', 'kenh_goi_y', 'kieu_dang', 'mau', 'mo_ta_ngan', 'ten_mon', 'tuyen_do']);
});

test('the prompt makes Claude read a price only when it is visible, never guess', () => {
  assert.match(ANALYZE_SYSTEM, /CHỈ điền gia_tren_anh khi thấy chữ số giá/);
  assert.match(ANALYZE_SYSTEM, /không đoán giá thị trường/i);
  assert.match(ANALYZE_SYSTEM, /JSON/);
});

test('imageUrl accepts only plain https links', () => {
  assert.equal(imageUrl('https://img.example.com/a.jpg'), 'https://img.example.com/a.jpg');
  assert.equal(imageUrl('  https://img.example.com/a.jpg?x=1 '.trim()), 'https://img.example.com/a.jpg?x=1');
  for (const bad of ['http://img.example.com/a.jpg', 'ftp://x/a.jpg', 'javascript:alert(1)', 'data:image/png;base64,AAAA',
    'file:///etc/passwd', 'https://user:pass@example.com/a.jpg', 'https://user@example.com/a.jpg', 'not a url', '', null, undefined, 5, {},
    'https://example.com/' + 'a'.repeat(2000)]) {
    assert.equal(imageUrl(bad), null, String(bad).slice(0, 40));
  }
});

test('parseModelJson survives fences and extra prose around the JSON', () => {
  const arr = '[{"caption":"a"}]';
  assert.deepEqual(parseModelJson(arr, 'array'), [{ caption: 'a' }]);
  assert.deepEqual(parseModelJson('```json\n' + arr + '\n```', 'array'), [{ caption: 'a' }]);
  assert.deepEqual(parseModelJson('Đây là kết quả:\n' + arr + '\nChúc bạn bán tốt!', 'array'), [{ caption: 'a' }]);
  assert.deepEqual(parseModelJson('{"posts":[{"caption":"b"}]}', 'array'), [{ caption: 'b' }]);
  assert.deepEqual(parseModelJson('Kết quả: {"ten_mon":"A"} xong', 'object'), { ten_mon: 'A' });
  for (const [text, kind] of [['', 'array'], ['không có json', 'array'], ['[1,2', 'array'], ['{"a":1}', 'array'], ['[1]', 'object'], [null, 'object'], [42, 'array']]) {
    assert.equal(parseModelJson(text, kind), null, String(text));
  }
});

test('claudeFailure gives a clear Vietnamese reason and never echoes the upstream body', () => {
  assert.equal(claudeFailure(400, 'image exceeds 5 MB maximum').status, 413);
  assert.match(claudeFailure(400, 'image exceeds 5 MB maximum').message, /5 MB/);
  assert.equal(claudeFailure(400, 'Unable to download the file from url').status, 422);
  assert.match(claudeFailure(400, 'Unable to download the file from url').message, /không tải được ảnh/);
  assert.match(claudeFailure(401, '{"error":"invalid x-api-key sk-ant-secret"}').message, /STUDIO_ANTHROPIC_KEY/);
  assert.match(claudeFailure(404, '').message, /STUDIO_CLAUDE_MODEL/);
  assert.equal(claudeFailure(429, '').status, 429);
  assert.match(claudeFailure(529, '').message, /quá tải/);
  assert.match(claudeFailure(500, '').message, /quá tải/);
  assert.match(claudeFailure(418, '').message, /418/);
  for (const status of [400, 401, 403, 404, 429, 500, 529, 418]) {
    assert.doesNotMatch(claudeFailure(status, 'sk-ant-secret-body').message, /sk-ant/);
  }
});

test('cleanProducts / cleanDetails keep what the model needs and drop junk', () => {
  assert.deepEqual(cleanProducts('x'), []);
  const products = cleanProducts([
    { id: 'p_1', name: 'Áo', price: 450000, category: 'Tuyến Tối Giản', link: '', details: 'Màu rêu, kaki' },
    { id: 'p_2', name: '', price: 1 }, null, 'str', { id: 'p_3', name: 'Quần', price: 'abc', details: { mau: 'Đen', 'bad key!': 'x', chat_lieu: 5 } },
  ]);
  assert.equal(products.length, 2);
  assert.equal(products[0].details, 'Màu rêu, kaki');
  assert.equal(products[1].price, undefined);
  assert.deepEqual(products[1].details, { mau: 'Đen' });
  assert.equal(cleanProducts(Array.from({ length: 100 }, (_, i) => ({ id: 'p' + i, name: 'n' + i }))).length, 40);
  assert.equal(cleanDetails('a'.repeat(1000)).length, 600);
  assert.equal(cleanDetails([]), undefined);
  assert.equal(cleanDetails(''), undefined);
});

test('cleanPosts drops items without a caption, filters channels and caps the count', () => {
  const posts = cleanPosts([
    { tuyen_do: 'Tuyến Tối Giản', caption: 'Bài 1', channels: ['IG', 'TikTok', 'IG'] },
    { caption: 123 }, { caption: '   ' }, null, 'str', { caption: 'Bài 2' },
  ], 5);
  assert.deepEqual(posts.map(p => p.caption), ['Bài 1', 'Bài 2']);
  assert.deepEqual(posts[0].channels, ['IG']);
  assert.deepEqual(posts[1].channels, []);
  assert.equal(posts[0].suggested_time, '');
  assert.equal(cleanPosts(Array.from({ length: 9 }, (_, i) => ({ caption: 'c' + i })), 3).length, 3);
  assert.deepEqual(cleanPosts('nope'), []);
  assert.ok(posts.every(p => p.channels.every(c => CHANNELS.includes(c))));
});

test('generateInstructions: one product asks for several drafts of that product, several products ask for grouping', () => {
  assert.match(generateInstructions(1, 3), /Chỉ có 1 món.*đúng 3 bản nháp/);
  assert.match(generateInstructions(8, 5), /Gom nhóm.*tối đa 5 bài/);
  assert.match(generateInstructions(1, 3), /không tự đặt giá/);
});

test('studio-api wires analyze_image: path through imagePath, url through imageUrl, signed link 300 s, no server-side fetch of the URL', () => {
  const api = readFileSync(new URL('../supabase/functions/studio-api/index.ts', import.meta.url), 'utf8');
  const fn = api.slice(api.indexOf('async function analyzeImage'), api.indexOf('async function analyzeImage') + 1400);
  assert.match(fn, /signedImage\(imagePath\(body\.image_path, workspace\), 300\)/);
  assert.match(fn, /imageUrl\(body\.image_url\)/);
  // the Claude block shape moved to _shared/studio_provider.mjs (claudeRequest); here the image is handed over as a link
  assert.match(fn, /type: "image_url", url/);
  const provider = readFileSync(new URL('../supabase/functions/_shared/studio_provider.mjs', import.meta.url), 'utf8');
  assert.match(provider, /type: "image", source: \{ type: "url", url: part\.url \}/);
  assert.doesNotMatch(fn, /fetch\(/, 'the server must not fetch the client-supplied URL itself');
  assert.match(api, /body\.action === "analyze_image"/);
  assert.match(provider, /Chưa cấu hình Claude cho Studio/);
});
