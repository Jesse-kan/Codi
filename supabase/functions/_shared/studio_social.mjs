// Public profile links for manual posting. Never fetch a pasted URL or infer account ownership.
export const labels = { FB:'Facebook Page', IG:'Instagram', Threads:'Threads' };
const invalid = 'Hãy dán link trực tiếp tới trang hoặc hồ sơ đúng nền tảng, không dùng link chia sẻ hay bài viết.';
export function profileUrl(channel, value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 2048 || /[\s\\]/.test(raw)) throw Error(invalid);
  let u;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw); }
  catch { throw Error(invalid); }
  if (u.username || u.password || u.port) throw Error(invalid);
  const host = u.hostname.replace(/^www\./,'');
  const path = u.pathname.replace(/\/$/,'').toLowerCase();
  if (channel === 'FB' && ['facebook.com','m.facebook.com','fb.com'].includes(host)) {
    const id = path === '/profile.php' ? u.searchParams.get('id') : path.match(/^\/people\/[^/]+\/(\d+)$/)?.[1];
    if (id && /^\d{1,24}$/.test(id)) return 'https://www.facebook.com/profile.php?id=' + id;
    if (/^\/[a-z0-9.]{1,80}$/.test(path) && !/\.php$/.test(path) &&
        !/^\/(groups|watch|pages|login|share|sharer|reel|reels|events|marketplace|stories|photo|videos|posts|feed|help|settings|messages|people|gaming|ads)$/.test(path))
      return 'https://www.facebook.com' + path;
  }
  if (channel === 'IG' && host === 'instagram.com' && /^\/[a-z0-9._]{1,30}$/.test(path)
      && !/^\/(p|reel|reels|stories|share|accounts|explore|direct|tv|about|legal)$/.test(path))
    return 'https://www.instagram.com' + path;
  if (channel === 'Threads' && ['threads.net','threads.com'].includes(host) && /^\/@[a-z0-9._]{1,30}$/.test(path))
    return 'https://www.threads.com' + path;
  throw Error(invalid);
}

export function links(input = []) {
  if (!Array.isArray(input)) throw Error(invalid);
  const used = new Set();
  return input.map(entry => {
    const channel = entry?.channel;
    const url = profileUrl(channel,entry?.url);
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name || name.length > 80 || /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(name))
      throw Error('Nhập tên gợi nhớ từ 1 đến 80 ký tự.');
    if (used.has(url)) throw Error('Liên kết này bị trùng với tài khoản đã lưu.');
    used.add(url);
    return {channel,name,url};
  });
}

// The read revision is also checked by studio_save_workspace. Old clients may omit the directory.
export function saveLinks(role, previous, proposed) {
  const before = links(previous);
  if (proposed === undefined) return before;
  const next = links(proposed);
  if (role !== 'owner' && JSON.stringify(before) !== JSON.stringify(next))
    throw Error('Chỉ Quản trị được sửa liên kết của shop.');
  return next;
}

export function draftUrls(urls = []) {
  if (!Array.isArray(urls) || urls.some(url => typeof url !== 'string'))
    throw Error('Danh sách liên kết không hợp lệ.');
  return urls;
}

export function targets(directory, channels, urls = []) {
  const saved = links(directory);
  if (!Array.isArray(urls)) throw Error(invalid);
  const chosen = saved.filter(x => channels.includes(x.channel) && urls.includes(x.url));
  if (chosen.length !== urls.length) throw Error('Liên kết đã thay đổi. Chọn lại tài khoản đăng bài.');
  for (const channel of channels) {
    if (saved.some(x => x.channel === channel) && !chosen.some(x => x.channel === channel))
      throw Error('Chọn ít nhất một tài khoản ' + labels[channel] + ' cho bài này.');
  }
  return chosen;
}

export function suggest(enabled, proposed) {
  const allowed = Object.keys(labels).filter(ch => enabled?.[ch]);
  const matching = allowed.filter(ch => proposed.includes(ch));
  return matching.length ? matching : allowed;
}

// The Meta permission each channel needs before CODI may post by itself.
export const publishScope = { FB:'pages_manage_posts', IG:'instagram_content_publish', Threads:'threads_content_publish' };
