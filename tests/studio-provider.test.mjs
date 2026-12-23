// Studio AI provider: Gemini or Claude per call. Runs the module the Edge Function imports; nothing here calls Gemini or Claude.
// The SQL side (default per shop, owner-only RPC) is covered by supabase/tests/70_studio_ai_provider.test.sql.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseModelJson } from '../supabase/functions/_shared/studio_ai.mjs';
import {
  DEFAULT_CLAUDE_MODEL, DEFAULT_GEMINI_MODEL, DEFAULT_PROVIDER, GEMINI_THINKING_HEADROOM, GEMINI_URL_REFUSAL, IMAGE_MAX_BYTES,
  PROVIDERS, aiReadiness, checkImageHeaders, claudeRequest, geminiEndpoint, geminiFailure, geminiRequest, imagePlan, isOwnStorageUrl,
  missingKeyFailure, modelFor, networkFailure, normalizeProvider, parseClaudeResponse, parseGeminiResponse, parseProviderResponse,
  providerFailure, providerLabel, providerRequest, readBodyLimited, resolveProvider, toBase64,
} from '../supabase/functions/_shared/studio_provider.mjs';

const api = readFileSync(new URL('../supabase/functions/studio-api/index.ts', import.meta.url), 'utf8');
const page = readFileSync(new URL('../studio-staging/index.html', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/migrations/20261216000200_studio_ai_provider.sql', import.meta.url), 'utf8');
const sqlTest = readFileSync(new URL('../supabase/tests/70_studio_ai_provider.test.sql', import.meta.url), 'utf8');

// ---------------------------------------------------------------- provider values and choice by role
test('only gemini and claude are valid providers, and gemini is the default', () => {
  assert.deepEqual(PROVIDERS, ['gemini', 'claude']);
  assert.equal(DEFAULT_PROVIDER, 'gemini');
  assert.equal(normalizeProvider('gemini'), 'gemini');
  assert.equal(normalizeProvider('claude'), 'claude');
  for (const bad of ['Claude', 'GEMINI', ' gemini', 'openai', '', null, undefined, 1, {}, ['claude']]) {
    assert.equal(normalizeProvider(bad), null, String(bad));
  }
  assert.equal(providerLabel('claude'), 'Claude');
  assert.equal(providerLabel('gemini'), 'Gemini');
});

test('owner may pick any provider per call; with no pick the shop default is used', () => {
  assert.deepEqual(resolveProvider('owner', undefined, 'gemini'), { provider: 'gemini', refusal: null });
  assert.deepEqual(resolveProvider('owner', '', 'claude'), { provider: 'claude', refusal: null });
  assert.deepEqual(resolveProvider('owner', 'claude', 'gemini'), { provider: 'claude', refusal: null });
  assert.deepEqual(resolveProvider('owner', 'gemini', 'claude'), { provider: 'gemini', refusal: null });
});

test('a missing or broken shop default falls back to gemini', () => {
  for (const shop of [undefined, null, '', 'openai']) {
    assert.equal(resolveProvider('owner', undefined, shop).provider, 'gemini');
    assert.equal(resolveProvider('editor', undefined, shop).provider, 'gemini');
  }
});

test('editor always uses the shop default: another provider is refused with 403 in Vietnamese', () => {
  assert.equal(resolveProvider('editor', undefined, 'claude').provider, 'claude');
  assert.equal(resolveProvider('editor', 'claude', 'claude').provider, 'claude');
  const refused = resolveProvider('editor', 'claude', 'gemini');
  assert.equal(refused.provider, null);
  assert.equal(refused.refusal.status, 403);
  assert.match(refused.refusal.message, /Chỉ Quản trị mới được đổi/);
  assert.match(refused.refusal.message, /Gemini/);
  assert.equal(resolveProvider('editor', 'gemini', 'claude').refusal.status, 403);
});

test('an unknown provider name is a 400 for everyone allowed to use AI; viewer and strangers get 403', () => {
  assert.equal(resolveProvider('owner', 'openai', 'gemini').refusal.status, 400);
  assert.equal(resolveProvider('editor', 'openai', 'gemini').refusal.status, 400);
  assert.equal(resolveProvider('owner', 5, 'gemini').refusal.status, 400);
  for (const role of ['viewer', '', null, undefined, 'admin']) {
    const r = resolveProvider(role, undefined, 'gemini');
    assert.equal(r.provider, null, String(role));
    assert.equal(r.refusal.status, 403, String(role));
  }
});

// ---------------------------------------------------------------- read never leaks secrets
test('aiReadiness only says whether each key is set, never the key', () => {
  const secrets = { STUDIO_GEMINI_KEY: 'AIza-secret-gemini-value', STUDIO_ANTHROPIC_KEY: 'sk-ant-secret-claude-value' };
  const none = aiReadiness(() => '');
  assert.deepEqual(none, { gemini: false, claude: false });
  assert.deepEqual(aiReadiness((n) => (n === 'STUDIO_GEMINI_KEY' ? secrets[n] : '')), { gemini: true, claude: false });
  const both = aiReadiness((n) => secrets[n] || '');
  assert.deepEqual(both, { gemini: true, claude: true });
  const json = JSON.stringify(both);
  for (const value of Object.values(secrets)) assert.ok(!json.includes(value));
  for (const value of Object.values(both)) assert.equal(typeof value, 'boolean');
  assert.deepEqual(Object.keys(both), ['gemini', 'claude']);
});

test('studio-api read returns ai_provider and ai_ready built from aiReadiness, and no key name or value', () => {
  const start = api.indexOf('if (body.action === "read")');
  const end = api.indexOf('const refusal = writeRefusal');
  assert.ok(start > 0 && end > start);
  const block = api.slice(start, end);
  assert.match(block, /ai_provider: await shopProvider\(workspace\)/);
  assert.match(block, /ai_ready: aiReadiness\(env\)/);
  assert.ok(!/STUDIO_[A-Z_]*KEY|env\("/.test(block), 'read must not touch a secret directly');
});

test('studio-api picks the provider through resolveProvider before any model call, and never retries on the other provider', () => {
  const gate = api.indexOf('writeRefusal(role');
  const pick = api.indexOf('resolveProvider(role, body.provider');
  const call = api.indexOf('await analyzeImage(body, workspace, choice.provider');
  assert.ok(gate > 0 && pick > gate && call > pick, 'role gate, then provider choice, then the call');
  assert.equal(api.split('providerRequest(').length - 1, 1, 'one request builder, one call site');
  assert.equal(api.split('await fetch(call.url').length - 1, 1, 'callModel makes exactly one provider call');
  assert.ok(!/provider\s*=\s*provider === "claude" \? "gemini"/.test(api));
  assert.match(api, /NO fallback to the other provider/);
});

test('the shop default is read defensively: a missing column (migration not run yet) still means gemini', () => {
  assert.match(api, /async function shopProvider/);
  assert.match(api, /!error && normalizeProvider\(row\?\.ai_provider\) \|\| DEFAULT_PROVIDER/);
});

// ---------------------------------------------------------------- Gemini request
test('Gemini text request: endpoint, key header name, system instruction, one user part, token cap', () => {
  const call = geminiRequest({ model: 'gemini-3.5-flash-lite', system: 'Hệ thống', content: 'Xin chào', maxTokens: 4096 });
  assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(call.keyHeader, 'x-goog-api-key');
  assert.ok(!JSON.stringify(call).includes('key='), 'the key never goes in the URL');
  assert.deepEqual(call.body.systemInstruction, { parts: [{ text: 'Hệ thống' }] });
  assert.deepEqual(call.body.contents, [{ role: 'user', parts: [{ text: 'Xin chào' }] }]);
  assert.equal(call.body.generationConfig.maxOutputTokens, 4096 + GEMINI_THINKING_HEADROOM);
  assert.equal(call.body.generationConfig.responseMimeType, undefined);
});

test('Gemini JSON mode asks for application/json', () => {
  const call = geminiRequest({ model: 'm', system: 's', content: 'c', maxTokens: 100, json: true });
  assert.equal(call.body.generationConfig.responseMimeType, 'application/json');
});

test('Gemini image request sends inline base64 with the mime type, then the instruction text', () => {
  const call = geminiRequest({
    model: 'gemini-3.5-flash-lite', system: 's', maxTokens: 1024, json: true,
    content: [{ type: 'image_data', mime: 'image/png', data: 'QUJD' }, { type: 'text', text: 'Phân tích' }],
  });
  assert.deepEqual(call.body.contents[0].parts, [{ inlineData: { mimeType: 'image/png', data: 'QUJD' } }, { text: 'Phân tích' }]);
  assert.ok(!JSON.stringify(call.body).includes('http'), 'no link of any kind goes to Gemini');
});

test('Gemini refuses to build a request that carries an image link (no URL fetching by or for Gemini)', () => {
  assert.throws(() => geminiRequest({
    model: 'm', system: 's', maxTokens: 10,
    content: [{ type: 'image_url', url: 'https://example.com/a.jpg' }],
  }), /GEMINI_NO_IMAGE_URL/);
});

test('the Gemini model name is limited to plain model-id characters before it goes into the URL', () => {
  assert.ok(geminiEndpoint('gemini-3.5-flash-lite'));
  for (const bad of ['', 'a/b', 'a?key=1', '../x', 'a b', 'a:generateContent', null, undefined, 'x'.repeat(81)]) {
    assert.equal(geminiEndpoint(bad), null, String(bad));
  }
  assert.throws(() => geminiRequest({ model: 'a/b', system: 's', content: 'c', maxTokens: 1 }), /BAD_GEMINI_MODEL/);
});

test('models come from the environment, with defaults, and an env override wins', () => {
  assert.equal(modelFor('gemini', () => ''), DEFAULT_GEMINI_MODEL);
  assert.equal(modelFor('claude', () => ''), DEFAULT_CLAUDE_MODEL);
  assert.equal(modelFor('gemini', (n) => (n === 'STUDIO_GEMINI_MODEL' ? 'gemini-x' : '')), 'gemini-x');
  assert.equal(modelFor('claude', (n) => (n === 'STUDIO_CLAUDE_MODEL' ? 'claude-x' : '')), 'claude-x');
});

test('Claude request keeps the shape the app used before (text string, image by url) and adds base64 support', () => {
  const text = claudeRequest({ model: 'm', system: 's', content: 'hi', maxTokens: 55 });
  assert.equal(text.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(text.keyHeader, 'x-api-key');
  assert.equal(text.headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(text.body, { model: 'm', max_tokens: 55, system: 's', messages: [{ role: 'user', content: 'hi' }] });
  const image = claudeRequest({
    model: 'm', system: 's', maxTokens: 1024,
    content: [{ type: 'image_url', url: 'https://x.test/a.jpg' }, { type: 'text', text: 'Phân tích' }],
  });
  assert.deepEqual(image.body.messages[0].content, [
    { type: 'image', source: { type: 'url', url: 'https://x.test/a.jpg' } }, { type: 'text', text: 'Phân tích' }]);
  assert.deepEqual(providerRequest('claude', { model: 'm', system: 's', content: 'hi', maxTokens: 55 }), text);
  assert.equal(providerRequest('gemini', { model: 'm', system: 's', content: 'hi', maxTokens: 55 }).keyHeader, 'x-goog-api-key');
});

test('no request carries a secret: the key is added by the caller as a header only', () => {
  for (const provider of PROVIDERS) {
    const call = providerRequest(provider, { model: 'm', system: 's', content: 'c', maxTokens: 10 });
    assert.ok(!('key' in call) && !('apiKey' in call));
    assert.ok(!Object.keys(call.headers).some((h) => /key|authorization/i.test(h)));
  }
});

// ---------------------------------------------------------------- Gemini response
const ok = (text, extra = {}) => ({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP', ...extra }] });

test('Gemini reply: plain text, joined parts, thought parts ignored', () => {
  const r = parseGeminiResponse(ok('  Caption mới  '));
  assert.deepEqual([r.ok, r.output, r.truncated], [true, 'Caption mới', false]);
  const joined = parseGeminiResponse({ candidates: [{ content: { parts: [{ text: 'a' }, { text: 'b' }] }, finishReason: 'STOP' }] });
  assert.equal(joined.output, 'ab');
  const thought = parseGeminiResponse({ candidates: [{ content: { parts: [{ text: 'suy nghĩ', thought: true }, { text: 'đáp án' }] }, finishReason: 'STOP' }] });
  assert.equal(thought.output, 'đáp án');
});

test('Gemini reply with or without a markdown fence both reach parseModelJson as the same array and object', () => {
  const raw = '[{"tuyen_do":"Tuyến Tối Giản","caption":"Mới về","channels":["IG"]}]';
  for (const text of [raw, '```json\n' + raw + '\n```', 'Đây là kế hoạch:\n' + raw]) {
    const r = parseGeminiResponse(ok(text));
    assert.equal(r.ok, true);
    assert.equal(parseModelJson(r.output, 'array')[0].caption, 'Mới về');
  }
  const obj = parseGeminiResponse(ok('```json\n{"ten_mon":"Áo"}\n```'));
  assert.equal(parseModelJson(obj.output, 'object').ten_mon, 'Áo');
});

test('Gemini reply blocked by the prompt filter: 422, says safety, names the reason, suggests Claude', () => {
  const r = parseGeminiResponse({ promptFeedback: { blockReason: 'SAFETY' } });
  assert.equal(r.ok, false);
  assert.equal(r.status, 422);
  assert.match(r.message, /^Gemini không trả lời vì bộ lọc an toàn \(SAFETY\)/);
  assert.match(r.message, /đổi sang Claude/);
  assert.match(parseGeminiResponse({ promptFeedback: { blockReason: 'IMAGE_SAFETY' } }).message, /IMAGE_SAFETY/);
  // a hostile reason string is not echoed
  assert.ok(!parseGeminiResponse({ promptFeedback: { blockReason: 'x<script>' } }).message.includes('<script>'));
});

test('Gemini candidate stopped for safety or other blocked reasons is refused even if it has partial text', () => {
  for (const finishReason of ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY']) {
    const r = parseGeminiResponse(ok('nửa chừng', { finishReason }));
    assert.equal(r.ok, false, finishReason);
    assert.equal(r.status, 422);
    assert.match(r.message, new RegExp(finishReason));
  }
});

test('Gemini empty reply: no candidates, no parts, blank text', () => {
  for (const result of [null, undefined, {}, { candidates: [] }, { candidates: [{}] },
    { candidates: [{ content: { parts: [] }, finishReason: 'STOP' }] }, ok('   '), ok('x', { content: { parts: [{ text: 'tư duy', thought: true }] } })]) {
    const r = parseGeminiResponse(result);
    assert.equal(r.ok, false, JSON.stringify(result));
    assert.equal(r.status, 502);
    assert.match(r.message, /^Gemini không trả nội dung\./);
  }
});

test('Gemini reply cut by the token limit: partial text is flagged truncated, no text says so', () => {
  const partial = parseGeminiResponse(ok('[{"caption":"dở', { finishReason: 'MAX_TOKENS' }));
  assert.deepEqual([partial.ok, partial.truncated], [true, true]);
  const none = parseGeminiResponse({ candidates: [{ content: { parts: [] }, finishReason: 'MAX_TOKENS' }] });
  assert.equal(none.ok, false);
  assert.match(none.message, /hết giới hạn độ dài/);
});

test('Claude reply parsing is the old behaviour: text parts joined, max_tokens means truncated, empty is an error', () => {
  const r = parseClaudeResponse({ content: [{ type: 'text', text: 'a' }, { type: 'tool_use' }, { type: 'text', text: 'b ' }], stop_reason: 'max_tokens' });
  assert.deepEqual([r.ok, r.output, r.truncated], [true, 'ab', true]);
  assert.equal(parseClaudeResponse({ content: [] }).message, 'Claude không trả nội dung.');
  assert.equal(parseClaudeResponse(null).ok, false);
  assert.equal(parseProviderResponse('claude', { content: [{ type: 'text', text: 'x' }] }).output, 'x');
  assert.equal(parseProviderResponse('gemini', ok('y')).output, 'y');
});

// ---------------------------------------------------------------- error mapping
test('Gemini errors map to a Vietnamese message that names Gemini and the code', () => {
  const secret = 'AIzaSySECRETSECRETSECRET';
  const body = `{"error":{"message":"bad ${secret}"}}`;
  const m400 = geminiFailure(400, body);
  assert.match(m400.message, /Gemini từ chối yêu cầu \(400\).*STUDIO_GEMINI_MODEL/);
  assert.equal(m400.status, 502);
  for (const code of [401, 403]) {
    const m = geminiFailure(code, body);
    assert.match(m.message, new RegExp(`^Khóa Gemini.*sai hoặc bị chặn \\(${code}\\).*STUDIO_GEMINI_KEY`));
  }
  assert.match(geminiFailure(404, '').message, /Không tìm thấy mô hình Gemini \(404\).*STUDIO_GEMINI_MODEL/);
  const m429 = geminiFailure(429, '');
  assert.equal(m429.status, 429);
  assert.match(m429.message, /^Gemini báo hết lượt miễn phí hôm nay.*\(429\)\. Thử lại sau hoặc đổi sang Claude\.$/);
  for (const code of [500, 503, 504]) {
    const m = geminiFailure(code, '');
    assert.equal(m.status, 502);
    assert.match(m.message, new RegExp(`Gemini đang lỗi hoặc quá tải \\(${code}\\)`));
  }
  assert.match(geminiFailure(418, '').message, /Gemini chưa trả kết quả \(mã 418\)/);
  for (const code of [400, 401, 403, 404, 429, 500, 503, 418]) {
    assert.ok(!geminiFailure(code, body).message.includes(secret), `no upstream text for ${code}`);
  }
});

test('Gemini: a wrong key arrives as 400 API_KEY_INVALID and is reported as a key problem, not a request problem', () => {
  const m = geminiFailure(400, '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}');
  assert.match(m.message, /Khóa Gemini.*không hợp lệ.*STUDIO_GEMINI_KEY/);
  assert.match(geminiFailure(400, '{"error":{"status":"FAILED_PRECONDITION"}}').message, /gói miễn phí chưa dùng được/);
});

test('every provider error mentions how to recover, and Claude errors are unchanged', () => {
  for (const code of [400, 401, 403, 404, 429, 500, 503]) {
    assert.match(geminiFailure(code, '').message, /Claude|Thử lại|Báo chủ shop/);
  }
  assert.match(providerFailure('claude', 401, '').message, /STUDIO_ANTHROPIC_KEY/);
  assert.match(providerFailure('claude', 429, '').message, /^Claude đang giới hạn/);
  assert.match(providerFailure('gemini', 429, '').message, /^Gemini báo hết lượt/);
});

test('timeout and connection failures name the provider', () => {
  assert.match(networkFailure('gemini', true, 55000).message, /^Gemini trả lời quá lâu \(hơn 55 giây\)/);
  assert.equal(networkFailure('gemini', true, 55000).status, 504);
  assert.match(networkFailure('claude', true, 100000).message, /^Claude trả lời quá lâu \(hơn 100 giây\)/);
  assert.match(networkFailure('gemini', false, 1).message, /^Không kết nối được tới Gemini/);
  assert.equal(networkFailure('claude', false, 1).status, 502);
});

test('a missing key says which secret to set and offers the other provider', () => {
  assert.match(missingKeyFailure('gemini').message, /STUDIO_GEMINI_KEY.*chọn Claude/);
  assert.match(missingKeyFailure('claude').message, /^Chưa cấu hình Claude cho Studio\..*STUDIO_ANTHROPIC_KEY.*chọn Gemini/);
  assert.equal(missingKeyFailure('gemini').status, 503);
});

// ---------------------------------------------------------------- images with Gemini
test('image plan: Gemini never takes a typed link; it only reads its own stored image', () => {
  assert.deepEqual(imagePlan('gemini', { hasPath: true, hasUrl: false }), { mode: 'inline', refusal: null });
  assert.deepEqual(imagePlan('gemini', { hasPath: true, hasUrl: true }), { mode: 'inline', refusal: null });
  const link = imagePlan('gemini', { hasPath: false, hasUrl: true });
  assert.equal(link.mode, null);
  assert.equal(link.refusal.status, 422);
  assert.equal(link.refusal.message, GEMINI_URL_REFUSAL);
  assert.equal(GEMINI_URL_REFUSAL, 'Link ảnh chỉ dùng được khi chọn Claude. Hãy tải ảnh lên hoặc đổi sang Claude.');
  assert.equal(imagePlan('gemini', { hasPath: false, hasUrl: false }).refusal.status, 400);
  assert.equal(imagePlan('claude', { hasPath: false, hasUrl: true }).mode, 'url');
  assert.equal(imagePlan('claude', { hasPath: true, hasUrl: false }).mode, 'url');
});

test('analyzeImage refuses a typed link for Gemini before it signs or fetches anything', () => {
  const start = api.indexOf('async function analyzeImage');
  const body = api.slice(start, api.indexOf('async function shopProvider'));
  assert.ok(body.indexOf('imagePlan(provider') < body.indexOf('signedImage('));
  assert.ok(body.indexOf('imagePlan(provider') < body.indexOf('ownImage('));
  // the only fetch that is not a model call is ownImage(), and it is fed a link this server just signed
  const fetches = [...api.matchAll(/await fetch\(/g)].length;
  // (the Sheets call lives in _shared/studio_sheets.mjs and only accepts script.google.com)
  assert.equal(fetches, 3, 'telegram, model call, own image: no new fetch of a user-supplied address');
  const own = api.slice(api.indexOf('async function ownImage'), api.indexOf('async function analyzeImage'));
  assert.match(own, /isOwnStorageUrl\(link, env\("SUPABASE_URL"\)\)/);
  assert.match(own, /redirect: "error"/);
  assert.match(own, /readBodyLimited\(response\)/);
});

test('downloaded image headers: only jpeg/png/webp, at most 5 MB', () => {
  assert.deepEqual(checkImageHeaders('image/jpeg', '1000'), { ok: true, mime: 'image/jpeg', status: 200, message: '' });
  assert.equal(checkImageHeaders('image/PNG; charset=binary', null).mime, 'image/png');
  assert.equal(checkImageHeaders('image/webp', String(IMAGE_MAX_BYTES)).ok, true);
  const big = checkImageHeaders('image/jpeg', String(IMAGE_MAX_BYTES + 1));
  assert.equal(big.ok, false);
  assert.equal(big.status, 413);
  assert.match(big.message, /5 MB.*Gemini/);
  for (const type of ['image/gif', 'image/svg+xml', 'text/html', 'application/json', '', null, undefined]) {
    const r = checkImageHeaders(type, '10');
    assert.equal(r.ok, false, String(type));
    assert.equal(r.status, 422);
  }
});

test('readBodyLimited stops at the limit even when Content-Length is missing or lies', async () => {
  const small = await readBodyLimited(new Response(new Uint8Array([1, 2, 3])), 10);
  assert.deepEqual([...small], [1, 2, 3]);
  assert.deepEqual([...await readBodyLimited(new Response(new Uint8Array(10)), 10)], new Array(10).fill(0));
  assert.equal(await readBodyLimited(new Response(new Uint8Array(11)), 10), null);
  const stream = new ReadableStream({
    start(controller) { for (let i = 0; i < 5; i++) controller.enqueue(new Uint8Array(4)); controller.close(); },
  });
  assert.equal(await readBodyLimited(new Response(stream), 10), null);
});

test('toBase64 matches Buffer for small and large inputs', () => {
  assert.equal(toBase64(new Uint8Array([65, 66, 67])), 'QUJD');
  const big = new Uint8Array(100000).map((_, i) => i % 251);
  assert.equal(toBase64(big), Buffer.from(big).toString('base64'));
  assert.equal(toBase64(new Uint8Array()), '');
});

test('only a https link on this project\'s own storage path is fetched by the server', () => {
  const own = 'https://abc.supabase.co';
  assert.equal(isOwnStorageUrl(own + '/storage/v1/object/sign/studio-images/a/b.jpg?token=t', own), true);
  for (const bad of [
    'http://abc.supabase.co/storage/v1/object/sign/x', 'https://evil.test/storage/v1/object/sign/x',
    'https://abc.supabase.co.evil.test/storage/v1/x', 'https://abc.supabase.co/rest/v1/x', 'https://abc.supabase.co:8443/storage/v1/x',
    'not a url', '', 'http://169.254.169.254/latest/meta-data/']) {
    assert.equal(isOwnStorageUrl(bad, own), false, bad);
  }
  assert.equal(isOwnStorageUrl(own + '/storage/v1/x', ''), false);
});

// ---------------------------------------------------------------- migration and page
test('migration: column with default and check, owner-only SECURITY DEFINER RPC with empty search_path and locked grants', () => {
  assert.match(migration, /add column ai_provider text not null default 'gemini' check \(ai_provider in \('gemini', 'claude'\)\)/);
  assert.match(migration, /create function public\.set_studio_ai_provider\(ws uuid, provider text\) returns jsonb/);
  assert.match(migration, /security definer set search_path = ''/);
  assert.match(migration, /if not public\.is_shop_owner\(ws\) then raise exception 'FORBIDDEN'/);
  assert.match(migration, /raise exception 'INVALID_PROVIDER'/);
  assert.match(migration, /revoke execute on function public\.set_studio_ai_provider\(uuid, text\) from public, anon;/);
  assert.match(migration, /grant execute on function public\.set_studio_ai_provider\(uuid, text\) to authenticated, service_role;/);
  assert.ok(!/grant (update|all|insert)[^;]*studio_workspaces/i.test(migration), 'no direct write privilege');
  const rollback = readFileSync(new URL('../docs/superpowers/plans/2026-12-16-studio-ai-provider-rollback.sql', import.meta.url), 'utf8');
  assert.match(rollback, /drop function if exists public\.set_studio_ai_provider\(uuid, text\)/);
  assert.match(rollback, /drop column if exists ai_provider/);
  assert.ok(existsSync(new URL('../supabase/tests/70_studio_ai_provider.test.sql', import.meta.url)));
  assert.match(sqlTest, /FORBIDDEN/);
  assert.match(sqlTest, /INVALID_PROVIDER/);
});

test('settings card: owner only, both providers, ready status, both notes in Vietnamese', () => {
  for (const id of ['studio-ai-settings', 'ai-default-gemini', 'ai-default-claude', 'ai-ready-gemini', 'ai-ready-claude', 'studio-ai-status']) {
    assert.ok(page.includes(`id="${id}"`), id);
  }
  for (const text of ['AI soạn bài', 'Gemini (miễn phí)', 'Claude (tính tiền theo lượt)', 'Đã cấu hình', 'Chưa có khóa',
    'Gemini miễn phí: Google có thể dùng nội dung gửi lên để cải thiện sản phẩm. Không đưa thông tin khách hàng vào.',
    'Claude tính tiền theo mỗi lần dùng, cần nạp tiền cho khóa.']) {
    assert.ok(page.includes(text), text);
  }
  assert.match(page, /toggle\('hidden', !\(cloud && cloudRole === 'owner'\)\)/);
  assert.ok(page.includes('"set_studio_ai_provider"'));
});

test('per-call picker: owner gets a select, editor gets a read-only line, and the pick is sent only by the owner then forgotten', () => {
  assert.ok((page.match(/data-ai-slot/g) || []).length >= 5, 'near every AI button: week plan, more, vision, compose, draft cards');
  assert.match(page, /Soạn bằng:/);
  assert.match(page, /'Đang soạn bằng ' \+ aiName\(aiShopProvider\)/);
  assert.match(page, /cloudRole === 'owner' && aiChoice \? \{ provider: aiChoice \} : \{\}/);
  // forgotten after the call, but only when the person is still in the shop the call was made for (GĐ3 round 2)
  assert.match(page, /finally \{ if \(pinned\.epoch === shopEpoch\) \{ aiChoice = null; renderAiPickers\(\); \} \}/);
  assert.match(page, /aiShopProvider = shared\.ai_provider === 'claude' \? 'claude' : 'gemini'/);
  assert.match(page, /ai_ready\?\.gemini/);
  assert.ok(page.includes("aiRequest('analyze_image', fields)"));
  assert.ok(page.includes('return aiRequest(action, fields, scope)'));
  assert.ok(!page.includes("cloud.request('analyze_image'"));
});

test('the page refuses a typed image link when Gemini is the provider, with the required wording', () => {
  assert.match(page, /currentAiProvider\(\) === 'gemini'[\s\S]{0,120}Link ảnh chỉ dùng được khi chọn Claude\. Hãy tải ảnh lên hoặc đổi sang Claude\./);
});

test('no em dash in anything this feature adds', () => {
  for (const file of [migration, sqlTest, readFileSync(new URL('../supabase/functions/_shared/studio_provider.mjs', import.meta.url), 'utf8'), api]) {
    assert.ok(!file.includes('—'));
  }
});
