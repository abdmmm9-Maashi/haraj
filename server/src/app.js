import { generateVapid, sendPush as wpSend } from './webpush.js';
import http from 'node:http';
import crypto from 'node:crypto';
import { SAUDI_CITIES } from './saudi-cities.js';
import { TERMS_VERSION, termsSections, contractText, sha } from './contract.js';
import fs from 'node:fs';
import path from 'node:path';
import { createDb } from './db.js';
import { seed } from './seed.js';
import * as U from './util.js';
import { HttpError, now, uid } from './util.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
// الإعدادات القابلة للتعديل من لوحة التحكم (القيمة الافتراضية، الحد الأدنى، الحد الأعلى)
const DEFAULTS = {
  package_fee: [30, 0, 50000], package_days: [30, 1, 365], bid_deposit: [20, 0, 5000], default_suspend_days: [3, 0, 365],
  min_minutes: [5, 1, 1440], max_minutes: [120, 1, 10080], default_minutes: [10, 1, 10080], min_increment: [5, 1, 100000],
  pay_hours: [24, 1, 720], hold_days: [7, 0, 60], voucher_auto_activate: [1, 0, 1], image_check: [1, 0, 1], commission_on: [1, 0, 1], commission_pct: [0, 0, 50], vat_on: [1, 0, 1], vat_pct: [15, 0, 30], violations_ban: [3, 1, 50],
  bots_count: [10, 1, 50], show_full_names: [1, 0, 1], reveal_at_close: [1, 0, 1], pay_stcpay: [0, 0, 1],
};
const TEXT_SETTINGS = ['bank_info', 'stcpay_info', 'invoice_name', 'invoice_vat_no', 'invoice_address'];
const QUICK_AMOUNTS = [10, 30, 50, 100, 500];
const ROLES = ['user', 'admin', 'finance', 'support'];
const RIYADH = 3 * 3600e3;

export async function createApp(cfg) {
  const db = await createDb(cfg);
  await seed(db, cfg);

  // ---------- الإعدادات ----------
  async function S() {
    const rows = await db.all('SELECT key,value FROM settings');
    const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const out = {};
    for (const [k, [d]] of Object.entries(DEFAULTS)) out[k] = m[k] !== undefined && m[k] !== '' && Number.isFinite(Number(m[k])) ? Number(m[k]) : d;
    for (const k of TEXT_SETTINGS) out[k] = m[k] || '';
    return out;
  }
  const setSetting = (k, v) => db.run('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT (key) DO UPDATE SET value=excluded.value', [k, String(v)]);

  // ---------- بث لحظي (SSE) + Web Push + رسائل خاصة ----------
  const streams = new Map();
  let vapidCache = null;
  async function vapid() {
    if (vapidCache) return vapidCache;
    const r = await db.get("SELECT value FROM settings WHERE key='vapid'");
    if (r) { try { vapidCache = JSON.parse(r.value); return vapidCache; } catch {} }
    vapidCache = generateVapid();
    await db.run("DELETE FROM settings WHERE key='vapid'");
    await db.run("INSERT INTO settings (key,value) VALUES ('vapid',?)", [JSON.stringify(vapidCache)]);
    return vapidCache;
  }
  async function pushTo(userId, title, body, url) {
    if (cfg.pushEnabled === false) return;
    const subs = await db.all('SELECT * FROM push_subs WHERE user_id=?', [userId]);
    if (!subs.length) return;
    const v = await vapid(), subject = cfg.vapidSubject || 'mailto:admin@haraj.app';
    for (const s of subs) {
      try {
        const st = await (cfg.pushSender || wpSend)(s, { title, body, url: url || '/', tag: 'haraj' }, v, subject);
        if (st === 404 || st === 410) await db.run('DELETE FROM push_subs WHERE id=?', [s.id]);
      } catch { /* الشبكة غير متاحة: لا نعطّل العملية الأصلية */ }
    }
  }
  function sse(userId, type, payload = {}) { for (const res of streams.get(userId) || []) res.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`); }
  // تنبيه لحظي بدون تخزين (مثل: تم تجاوز مزايدتك)
  async function ping(userId, title, body, link) { sse(userId, 'ping', { title, body, link }); pushTo(userId, title, body, link).catch(() => {}); }
  // رسالة خاصة على المنصة (تُخزَّن في صندوق الرسائل)
  async function msg(userId, title, body, link) {
    await db.run('INSERT INTO messages (id,user_id,title,body,link,created_at) VALUES (?,?,?,?,?,?)', [uid(), userId, title, body, link || null, now()]);
    sse(userId, 'message', { title, body, link });
    pushTo(userId, title, body, link).catch(() => {});
  }

  // ---------- الرسائل النصية ----------
  async function sendSms(phone, text) {
    if (cfg.smsProvider === 'http' && cfg.smsWebhookUrl) {
      const r = await fetch(cfg.smsWebhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cfg.smsWebhookToken ? { authorization: `Bearer ${cfg.smsWebhookToken}` } : {}) },
        body: JSON.stringify({ to: phone, text }),
      });
      if (!r.ok) throw new HttpError(502, 'تعذر إرسال الرسالة، حاول لاحقاً');
    } else if (cfg.smsProvider === 'authentica') {
      // Authentica: نرسل الرمز الذي ولّدناه نحن ونتحقق منه محلياً. نص الرسالة يحدده القالب (AUTHENTICA_TEMPLATE_ID) في بوابة Authentica
      if (!cfg.authenticaKey) { console.error('[SMS:authentica] المفتاح AUTHENTICA_API_KEY غير مضبوط'); throw new HttpError(502, 'تعذر إرسال الرسالة، حاول لاحقاً'); }
      const code = (String(text).match(/\d{6}/) || [])[0];
      const body = { method: 'sms', phone, otp: code };
      if (cfg.authenticaTemplate) body.template_id = Number(cfg.authenticaTemplate);
      let r;
      try {
        r = await fetch('https://api.authentica.sa/api/v2/send-otp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'X-Authorization': cfg.authenticaKey }, body: JSON.stringify(body) });
      } catch (e) { console.error('[SMS:authentica] تعذر الاتصال:', e.message); throw new HttpError(502, 'تعذر إرسال الرسالة، حاول لاحقاً'); }
      if (!r.ok) { console.error(`[SMS:authentica] فشل الإرسال HTTP ${r.status}:`, (await r.text().catch(() => '')).slice(0, 500)); throw new HttpError(502, 'تعذر إرسال الرسالة، حاول لاحقاً'); }
    } else if (cfg.log) console.log(`[SMS:console] ${phone} -> ${text}`);
  }

  const otpIpLimit = U.makeLimiter(cfg.otpIpLimit ?? 20, 10 * 60e3);
  const apiLimit = U.makeLimiter(cfg.apiLimitPerMin ?? 3000, 60e3);
  const bidLimit = U.makeLimiter(30, 10e3);

  // ---------- أدوات ----------
  const fmtDate = (t) => new Date(t + RIYADH).toISOString().slice(0, 10);
  const STAFF = ['admin', 'finance', 'support'];
  const isStaff = (u) => STAFF.includes(u?.role);
  const cleanName = (n) => { const s = String(n || ''); return s.length ? s[0] + '***' : '***'; };
  // أيام العمل في السعودية: الأحد–الخميس
  function addWorkingDays(ts, n) {
    let d = new Date(ts + RIYADH);
    let left = n;
    while (left > 0) { d = new Date(d.getTime() + 86400e3); const w = d.getUTCDay(); if (w !== 5 && w !== 6) left--; }
    return d.getTime() - RIYADH;
  }
  async function zoneFor(lat, lng) {
    const zones = await db.all('SELECT * FROM zones WHERE active=1');
    let best = null;
    for (const z of zones) { const d = U.haversineKm(lat, lng, z.lat, z.lng); if (d <= z.radius_km && (!best || d < best.d)) best = { z, d }; }
    return best?.z || null;
  }
  async function recordDevice(userId, ip, device) {
    const dev = String(device || '').slice(0, 64);
    const ex = await db.get('SELECT 1 AS x FROM user_devices WHERE user_id=? AND ip=? AND device=?', [userId, ip, dev]);
    if (ex) await db.run('UPDATE user_devices SET last_seen=? WHERE user_id=? AND ip=? AND device=?', [now(), userId, ip, dev]);
    else await db.run('INSERT INTO user_devices (user_id,ip,device,last_seen) VALUES (?,?,?,?)', [userId, ip, dev, now()]);
  }
  async function assertNotBanned(ip, device) {
    const dev = String(device || '').slice(0, 64);
    if (await db.get("SELECT 1 AS x FROM bans WHERE (kind='ip' AND value=?) OR (kind='device' AND value=? AND value<>'')", [ip, dev])) throw new HttpError(403, 'تم حظر هذا الجهاز من المنصة بسبب مخالفة');
  }
  async function nextInvoiceNo() {
    const c = (await db.get('SELECT COUNT(*) AS n FROM invoices')).n;
    return `HR-${new Date(Date.now() + RIYADH).getUTCFullYear()}-${String(c + 1).padStart(6, '0')}`;
  }

  async function authUser(token) {
    const p = U.verifyToken(token, cfg.secret);
    if (!p) return null;
    const u = await db.get('SELECT * FROM users WHERE id=?', [p.uid]);
    return u && u.active ? u : null;
  }
  async function verStatus(userId) {
    const rows = await db.all('SELECT v.kind,v.status,v.reject_reason,v.contract_id,c.status AS cs FROM verifications v LEFT JOIN contracts c ON c.id=v.contract_id WHERE v.user_id=?', [userId]);
    const out = { seller: { status: 'none' }, bidder: { status: 'none' } };
    for (const r of rows) out[r.kind] = r.cs === 'suspended' ? { status: 'suspended', reason: 'العقد موقوف من الإدارة', contract_id: r.contract_id } : { status: r.status, reason: r.reject_reason, contract_id: r.contract_id };
    return out;
  }
  async function meView(u) {
    const zone = u.zone_id ? await db.get('SELECT id,name FROM zones WHERE id=?', [u.zone_id]) : null;
    return {
      id: u.id, phone: u.phone, name: u.name, role: u.role, avatar: u.avatar, wallet: u.wallet, iban: u.iban || '',
      package_until: u.package_until && u.package_until > now() ? u.package_until : null, sub_auto: u.sub_auto !== 0, bid_ban_until: u.bid_ban_until && u.bid_ban_until > now() ? u.bid_ban_until : null, zone, has_location: u.lat != null,
      rating_seller: await ratingSummary(u.id, 'seller'), rating_buyer: await ratingSummary(u.id, 'buyer'),
      verified: await verStatus(u.id), violations: u.violations,
      unread_messages: (await db.get('SELECT COUNT(*) AS n FROM messages WHERE user_id=? AND read=0', [u.id])).n,
    };
  }

  // ---------- الراوتر ----------
  const routes = [];
  const route = (method, pattern, auth, handler) => {
    const keys = [];
    const rx = new RegExp('^' + pattern.replace(/:([a-z_]+)/gi, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    routes.push({ method, rx, keys, auth, handler });
  };

  route('GET', '/api/health', false, async () => ({ ok: true, db: db.kind }));
  route('GET', '/api/config', false, async () => {
    const s = await S();
    return {
      package_fee: s.package_fee, package_days: s.package_days, bid_deposit: s.bid_deposit, commission_on: !!s.commission_on, commission_pct: s.commission_pct, vat_on: !!s.vat_on, vat_pct: s.vat_pct, min_minutes: s.min_minutes,
      max_minutes: s.max_minutes, default_minutes: s.default_minutes, min_increment: s.min_increment, pay_hours: s.pay_hours, hold_days: s.hold_days,
      bank_info: s.bank_info, stcpay_info: s.stcpay_info, quick_amounts: QUICK_AMOUNTS, categories: await db.all('SELECT id,name,icon FROM categories WHERE active=1 ORDER BY sort'),
      zones: await db.all('SELECT id,name,radius_km FROM zones WHERE active=1 ORDER BY name'),
    };
  });

  // --- الدخول ---
  async function issueOtp(phone, prefix) {
    const recent = await db.get('SELECT COUNT(*) AS n FROM otps WHERE phone=? AND created_at>?', [phone, now() - 10 * 60e3]);
    if (recent.n >= 3) throw new HttpError(429, 'تم إرسال عدة رموز، انتظر 10 دقائق');
    const code = cfg.fixedOtp || U.randomCode();
    await db.run('INSERT INTO otps (id,phone,code_hash,expires_at,created_at) VALUES (?,?,?,?,?)', [uid(), phone, U.hashCode(phone, code, cfg.secret), now() + 5 * 60e3, now()]);
    await sendSms(phone, prefix + code);
    return code;
  }
  async function takeOtp(phone, codeRaw) {
    const code = String(codeRaw || '').trim();
    if (!/^\d{6}$/.test(code)) throw new HttpError(400, 'أدخل رمز التحقق (6 أرقام)');
    const otp = await db.get('SELECT * FROM otps WHERE phone=? AND used=0 AND expires_at>? ORDER BY created_at DESC LIMIT 1', [phone, now()]);
    if (!otp || otp.attempts >= 5) throw new HttpError(400, 'الرمز منتهي، اطلب رمزاً جديداً');
    if (!U.safeEqual(otp.code_hash, U.hashCode(phone, code, cfg.secret))) { await db.run('UPDATE otps SET attempts=attempts+1 WHERE id=?', [otp.id]); throw new HttpError(400, 'الرمز غير صحيح'); }
    await db.run('UPDATE otps SET used=1 WHERE id=?', [otp.id]);
  }
  const dateAr = () => new Date(now() + RIYADH).toISOString().slice(0, 10);
  const company = async () => (await S()).invoice_name || 'Used';
  route('GET', '/api/terms', false, async () => {
    const s = await S();
    return { version: TERMS_VERSION, company: await company(), sections: termsSections(s, await company()) };
  });
  route('POST', '/api/auth/otp', false, async ({ body, ip, req }) => {
    if (!otpIpLimit(ip)) throw new HttpError(429, 'محاولات كثيرة، حاول بعد قليل');
    await assertNotBanned(ip, req.headers['x-device']);
    const phone = U.normPhone(body.phone);
    if (!phone) throw new HttpError(400, 'رقم الجوال غير صحيح');
    const exists = !!(await db.get('SELECT 1 AS x FROM users WHERE phone=?', [phone]));
    // التسجيل الجديد لا يتم إلا بعد قراءة الشروط والموافقة عليها (تُسجَّل الموافقة بنسخة النص)
    if (!exists && body.accept_terms !== true) return { ok: false, need_terms: true, new_user: true };
    const code = await issueOtp(phone, `رمز التحقق في Used: `);
    if (!exists) await db.run('INSERT INTO terms_accept (id,phone,version,text_hash,ip,device,created_at) VALUES (?,?,?,?,?,?,?)', [uid(), phone, TERMS_VERSION, sha(JSON.stringify(termsSections(await S()))), ip, String(req.headers['x-device'] || ''), now()]);
    return { ok: true, new_user: !exists, ...(cfg.showOtp ? { dev_code: code } : {}) };
  });
  route('POST', '/api/auth/verify', false, async ({ body, ip, req }) => {
    await assertNotBanned(ip, req.headers['x-device']);
    const phone = U.normPhone(body.phone);
    const code = String(body.code || '').trim();
    if (!phone || !/^\d{6}$/.test(code)) throw new HttpError(400, 'بيانات غير صحيحة');
    const otp = await db.get('SELECT * FROM otps WHERE phone=? AND used=0 AND expires_at>? ORDER BY created_at DESC LIMIT 1', [phone, now()]);
    if (!otp || otp.attempts >= 5) throw new HttpError(400, 'الرمز منتهي، اطلب رمزاً جديداً');
    if (!U.safeEqual(otp.code_hash, U.hashCode(phone, code, cfg.secret))) {
      await db.run('UPDATE otps SET attempts=attempts+1 WHERE id=?', [otp.id]);
      throw new HttpError(400, 'الرمز غير صحيح');
    }
    let user = await db.get('SELECT * FROM users WHERE phone=?', [phone]);
    if (user && !user.active) throw new HttpError(403, `الحساب موقوف${user.ban_reason ? ': ' + user.ban_reason : ''}`);
    const newName = user ? null : U.str(body.name, 2, 60, 'الاسم');
    if (!user && !(await db.get('SELECT 1 AS x FROM terms_accept WHERE phone=? AND user_id IS NULL', [phone]))) throw new HttpError(400, 'يجب الموافقة على الشروط أولاً');
    await db.run('UPDATE otps SET used=1 WHERE id=?', [otp.id]);
    if (!user) {
      const id = uid();
      await db.run("INSERT INTO users (id,phone,name,role,created_at) VALUES (?,?,?,'user',?)", [id, phone, newName, now()]);
      user = await db.get('SELECT * FROM users WHERE id=?', [id]);
      await db.run('UPDATE terms_accept SET user_id=? WHERE phone=? AND user_id IS NULL', [id, phone]);
    }
    await recordDevice(user.id, ip, req.headers['x-device']);
    return { token: U.signToken({ uid: user.id, exp: now() + 30 * 86400e3 }, cfg.secret), user: await meView(user) };
  });

  route('GET', '/api/me', true, async ({ user }) => meView(user));
  route('PATCH', '/api/me', true, async ({ user, body }) => {
    if (body.name !== undefined) await db.run('UPDATE users SET name=? WHERE id=?', [U.str(body.name, 2, 60, 'الاسم'), user.id]);
    if (body.iban !== undefined) {
      const iban = String(body.iban).replace(/\s/g, '').toUpperCase();
      if (iban && !/^SA\d{22}$/.test(iban)) throw new HttpError(400, 'رقم الآيبان غير صحيح (SA ثم 22 رقماً)');
      await db.run('UPDATE users SET iban=? WHERE id=?', [iban || null, user.id]);
    }
    return meView(await db.get('SELECT * FROM users WHERE id=?', [user.id]));
  });
  route('POST', '/api/me/location', true, async ({ user, body, ip, req }) => {
    const lat = U.num(body.lat, -90, 90, 'الإحداثيات'), lng = U.num(body.lng, -180, 180, 'الإحداثيات');
    const z = await zoneFor(lat, lng);
    await db.run('UPDATE users SET lat=?, lng=?, zone_id=? WHERE id=?', [U.approx(lat), U.approx(lng), z?.id || null, user.id]);
    await recordDevice(user.id, ip, req.headers['x-device']);
    return { zone: z ? { id: z.id, name: z.name } : null };
  });

  // --- رفع الملفات: تُحفظ في قاعدة البيانات ---
  // فحص الصور المنشورة في الإعلانات (محتوى إباحي/عنيف...) عبر نموذج Claude. صور الهوية والإيصالات (private) لا تُرسل لأي جهة خارجية.
  async function moderateImage(buf, ext) {
    if (!cfg.moderationKey || !(await S()).image_check) return { skipped: true };
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: AbortSignal.timeout(20000),
        headers: { 'content-type': 'application/json', 'x-api-key': cfg.moderationKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: cfg.moderationModel || 'claude-haiku-5-5', max_tokens: 120, messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, data: buf.toString('base64') } },
          { type: 'text', text: 'You moderate product photos for a Saudi online marketplace. Mark the image UNSAFE if it contains nudity, sexual or pornographic content, revealing/lewd imagery, graphic violence or gore, or items clearly prohibited for sale (illegal drugs, weapons being sold, alcohol, pork products). Normal product photos are safe. Reply with ONLY a JSON object: {"safe": true|false, "reason": "<short english category>"}' }] }] }),
      });
      if (!r.ok) { console.error('[moderation] HTTP', r.status); return { error: true }; }
      const j = await r.json();
      const m = String(j?.content?.[0]?.text || '').match(/\{[\s\S]*\}/);
      const v = m ? JSON.parse(m[0]) : null;
      if (!v || typeof v.safe !== 'boolean') return { error: true };
      return { safe: v.safe, reason: String(v.reason || '').slice(0, 60) };
    } catch (e) { console.error('[moderation] ', e.message); return { error: true }; } // عند تعطل الخدمة لا نمنع البائعين
  }
  route('POST', '/api/uploads', true, async ({ user, body }) => {
    const buf = Buffer.from(String(body.data || ''), 'base64');
    if (buf.length < 100 || buf.length > 8 * 1024 * 1024) throw new HttpError(400, 'حجم الصورة كبير جداً (الحد 8MB)');
    let ext = null;
    if (buf[0] === 0xff && buf[1] === 0xd8) ext = 'jpg';
    else if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ext = 'png';
    else if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') ext = 'webp';
    if (!ext) throw new HttpError(400, 'يُسمح بصور JPG/PNG/WEBP فقط');
    const kind = body.kind === 'private' ? 'private' : 'public';
    if (kind === 'public') {
      const mod = await moderateImage(buf, ext);
      if (mod.safe === false) {
        console.warn(`[moderation] رُفضت صورة من ${user.id}: ${mod.reason}`);
        await db.run("INSERT INTO tickets (id,user_id,kind,text,created_at) VALUES (?,?,'report',?,?)", [uid(), user.id, `🤖 رُفضت صورة تلقائياً (${mod.reason}) عند محاولة نشر إعلان.`, now()]);
        throw new HttpError(400, 'الصورة مخالفة لشروط المنصة (محتوى غير لائق أو ممنوع). ارفع صورة أخرى.');
      }
    }
    const name = `${user.id}_${uid()}.${ext}`;
    await db.run('INSERT INTO files (name,kind,owner_id,data,created_at) VALUES (?,?,?,?,?)', [name, kind, user.id, buf.toString('base64'), now()]);
    return { url: kind === 'private' ? `/api/files/${name}` : `/uploads/public/${name}` };
  });
  route('GET', '/api/files/:name', true, async ({ user, params, res }) => {
    const name = params.name;
    if (!/^[\w-]+\.(jpg|png|webp)$/.test(name)) throw new HttpError(404, 'غير موجود');
    if (!name.startsWith(user.id + '_') && !isStaff(user)) {
      // الطرف الآخر في الطلب يرى صورة إيصال الدفع/الاستلام
      const ok = await db.get('SELECT 1 AS x FROM orders WHERE (buyer_id=? OR seller_id=?) AND (receive_photo=? OR pay_photo=?)', [user.id, user.id, '/api/files/' + name, '/api/files/' + name]);
      if (!ok) throw new HttpError(403, 'غير مسموح');
    }
    const row = await db.get("SELECT data FROM files WHERE name=? AND kind='private'", [name]);
    if (!row) throw new HttpError(404, 'غير موجود');
    res.writeHead(200, { 'content-type': MIME['.' + name.split('.').pop()], 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' });
    res.end(Buffer.from(row.data, 'base64'));
    return undefined;
  });

  // --- Web Push ---
  route('GET', '/api/push/key', false, async () => ({ key: (await vapid()).publicKey }));
  route('POST', '/api/push/subscribe', true, async ({ user, body }) => {
    const endpoint = String(body.endpoint || ''), p256dh = String(body.keys?.p256dh || ''), auth = String(body.keys?.auth || '');
    if (!/^https:\/\/[^\s]{10,600}$/.test(endpoint) || !p256dh || !auth || p256dh.length > 200 || auth.length > 100) throw new HttpError(400, 'اشتراك غير صحيح');
    await db.run('DELETE FROM push_subs WHERE endpoint=?', [endpoint]);
    await db.run('INSERT INTO push_subs (id,user_id,endpoint,p256dh,auth,created_at) VALUES (?,?,?,?,?,?)', [uid(), user.id, endpoint, p256dh, auth, now()]);
    return { ok: true };
  });
  route('POST', '/api/push/unsubscribe', true, async ({ user, body }) => {
    await db.run('DELETE FROM push_subs WHERE user_id=? AND endpoint=?', [user.id, String(body.endpoint || '')]);
    return { ok: true };
  });
  route('GET', '/api/push/status', true, async ({ user }) => ({ subscribed: ((await db.get('SELECT COUNT(*) AS n FROM push_subs WHERE user_id=?', [user.id])).n || 0) > 0 }));

  // --- الرسائل الخاصة ---
  route('GET', '/api/messages', true, async ({ user }) => ({ items: await db.all('SELECT id,title,body,link,read,created_at FROM messages WHERE user_id=? ORDER BY created_at DESC LIMIT 100', [user.id]) }));
  route('POST', '/api/messages/read', true, async ({ user }) => { await db.run('UPDATE messages SET read=1 WHERE user_id=?', [user.id]); return { ok: true }; });

  // --- التوثيق (بائع / مزايد) ---
  async function contractFor(user, kind, idn, dateStr) {
    const sv = await S();
    return contractText({ s: sv, company: await company(), kind, name: user.name, idNumber: idn, phone: user.phone, dateStr });
  }
  const kindOf = (k) => (k === 'seller' ? 'seller' : k === 'bidder' ? 'bidder' : null);
  const idOf = (v) => { const idn = String(v || '').trim(); if (!/^[12]\d{9}$/.test(idn)) throw new HttpError(400, 'رقم الهوية/الإقامة يتكون من 10 أرقام'); return idn; };
  // معاينة العقد باسم العميل ورقم هويته قبل التوقيع
  route('POST', '/api/contract/preview', true, async ({ user, body }) => {
    const kind = kindOf(body.kind); if (!kind) throw new HttpError(400, 'نوع التوثيق غير صحيح');
    const idn = idOf(body.id_number);
    return { text: await contractFor(user, kind, idn, dateAr()), hash: sha(await contractFor(user, kind, idn, '')), version: TERMS_VERSION };
  });
  // رمز التوقيع يُرسل إلى جوال العميل
  route('POST', '/api/contract/otp', true, async ({ user, ip }) => {
    if (!otpIpLimit(ip)) throw new HttpError(429, 'محاولات كثيرة، حاول بعد قليل');
    const code = await issueOtp(user.phone, 'رمز توقيع عقد Used: ');
    return { ok: true, ...(cfg.showOtp ? { dev_code: code } : {}) };
  });
  // --- التوثيق (بائع / مزايد): هوية + صورة + عقد موقّع برمز OTP ثم مراجعة الإدارة ---
  route('POST', '/api/verifications', true, async ({ user, body, ip, req }) => {
    const kind = kindOf(body.kind); if (!kind) throw new HttpError(400, 'نوع التوثيق غير صحيح');
    const idn = idOf(body.id_number);
    if (!new RegExp(`^/api/files/${user.id}_[\\w-]+\\.(jpg|png|webp)$`).test(String(body.id_photo || ''))) throw new HttpError(400, 'أرفق صورة الهوية');
    const ex = await db.get('SELECT * FROM verifications WHERE user_id=? AND kind=?', [user.id, kind]);
    if (ex?.status === 'approved') throw new HttpError(400, 'حسابك موثّق مسبقاً');
    if (body.agree !== true) throw new HttpError(400, 'يجب قراءة العقد والموافقة عليه');
    if (body.contract_hash !== sha(await contractFor(user, kind, idn, ''))) throw new HttpError(400, 'تغيّر نص العقد، أعد فتح المعاينة وراجعه');
    await takeOtp(user.phone, body.code);
    const cid = uid(), text = await contractFor(user, kind, idn, dateAr());
    const comp = await company();
    await db.tx(async (t) => {
      const yr = new Date(now() + RIYADH).getUTCFullYear();
      const no = `HC-${yr}-${String(((await t.get('SELECT COUNT(*) AS n FROM contracts')).n) + 1).padStart(6, '0')}`;
      await t.run('INSERT INTO contracts (id,no,company,user_id,kind,version,name,id_number,phone,text,text_hash,ip,device,signed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [cid, no, comp, user.id, kind, TERMS_VERSION, user.name, idn, user.phone, text, sha(text), ip, String(req.headers['x-device'] || ''), now()]);
      if (ex) await t.run("UPDATE verifications SET id_number=?, id_photo=?, contract_id=?, status='pending', reject_reason=NULL, created_at=? WHERE id=?", [idn, body.id_photo, cid, now(), ex.id]);
      else await t.run('INSERT INTO verifications (id,user_id,kind,id_number,id_photo,contract_id,created_at) VALUES (?,?,?,?,?,?,?)', [uid(), user.id, kind, idn, body.id_photo, cid, now()]);
    });
    return { ok: true, contract_id: cid };
  });
  route('GET', '/api/contracts/:id', true, async ({ user, params }) => {
    const c = await db.get('SELECT * FROM contracts WHERE id=?', [params.id]);
    if (!c || (c.user_id !== user.id && !isStaff(user)) || (c.status === 'deleted' && !isStaff(user))) throw new HttpError(404, 'العقد غير موجود');
    const events = await db.all('SELECT action,detail,created_at FROM contract_events WHERE contract_id=? ORDER BY created_at', [c.id]);
    return { status: c.status, events, id: c.id, no: c.no, company: c.company, kind: c.kind, version: c.version, name: c.name, id_number: c.id_number, phone: c.phone, text: c.text, text_hash: c.text_hash, signed_at: c.signed_at, ip: isStaff(user) ? c.ip : undefined };
  });

  // --- المحفظة (رصيد لرسوم الدخول والباقة) ---
  route('GET', '/api/wallet', true, async ({ user }) => {
    const u = await db.get('SELECT wallet FROM users WHERE id=?', [user.id]);
    return {
      balance: u.wallet,
      held: (await db.get("SELECT COALESCE(SUM(amount),0) AS v FROM deposits WHERE user_id=? AND status='held'", [user.id])).v,
      txs: await db.all('SELECT amount,kind,ref,created_at FROM wallet_tx WHERE user_id=? ORDER BY created_at DESC LIMIT 100', [user.id]),
      topups: await db.all('SELECT id,amount,ref,status,reject_reason,created_at FROM topups WHERE user_id=? ORDER BY created_at DESC LIMIT 20', [user.id]),
    };
  });
  route('POST', '/api/wallet/topup', true, async ({ user, body }) => {
    const amount = U.int(body.amount, 10, 50000, 'المبلغ');
    const ref = U.str(body.ref, 3, 60, 'رقم الحوالة');
    const photo = body.photo && new RegExp(`^/api/files/${user.id}_[\\w-]+\\.(jpg|png|webp)$`).test(body.photo) ? body.photo : null;
    const pend = await db.get("SELECT COUNT(*) AS n FROM topups WHERE user_id=? AND status='pending'", [user.id]);
    if (pend.n >= 3) throw new HttpError(400, 'لديك طلبات شحن قيد المراجعة');
    await db.run('INSERT INTO topups (id,user_id,amount,ref,photo,created_at) VALUES (?,?,?,?,?,?)', [uid(), user.id, amount, ref, photo, now()]);
    return { ok: true };
  });
  // --- الدفع الإلكتروني لشحن المحفظة: sim (تجريبي) | moyasar (مدى/بطاقات/Apple Pay) | manual (تحويل بنكي فقط) ---
  const payMode = () => (cfg.payMode === 'moyasar' && cfg.moyasarSecret && cfg.moyasarPublishable ? 'moyasar' : cfg.payMode === 'sim' ? 'sim' : 'manual');
  async function creditPayment(pid, ref) {
    const r = await db.tx(async (t) => {
      const p = await t.get('SELECT * FROM payments WHERE id=?', [pid]);
      if (!p || p.status !== 'initiated') return null;
      const u = await t.run("UPDATE payments SET status='paid', provider_ref=?, paid_at=? WHERE id=? AND status='initiated'", [ref, now(), pid]);
      if (!u.changes) return null;
      await t.run('UPDATE users SET wallet=wallet+? WHERE id=?', [p.amount, p.user_id]);
      await t.run("INSERT INTO wallet_tx (id,user_id,amount,kind,ref,created_at) VALUES (?,?,?,'topup',?,?)", [uid(), p.user_id, p.amount, `دفع إلكتروني ${p.provider}`, now()]);
      return p;
    });
    if (r) await msg(r.user_id, 'تم شحن رصيدك', `أضيف ${r.amount} ر.س إلى محفظتك.`, '#/wallet');
    return r;
  }
  route('GET', '/api/pay/config', false, async () => ({
    mode: payMode(), min: 10, max: 5000, stcpay: !!(await S()).pay_stcpay, quick_amounts: QUICK_AMOUNTS,
    ...(payMode() === 'moyasar' ? { publishable_key: cfg.moyasarPublishable, js: cfg.moyasarJs, css: cfg.moyasarCss } : {}),
  }));
  route('POST', '/api/pay/topup', true, async ({ user, body, req }) => {
    const mode = payMode();
    if (mode === 'manual') throw new HttpError(400, 'الدفع الإلكتروني غير مفعّل، استخدم التحويل البنكي');
    const amount = U.int(body.amount, 10, 5000, 'المبلغ');
    const id = uid();
    await db.run('INSERT INTO payments (id,user_id,amount,provider,created_at) VALUES (?,?,?,?,?)', [id, user.id, amount, mode, now()]);
    const proto = req.headers['x-forwarded-proto']?.split(',')[0] || 'http', host = req.headers['x-forwarded-host'] || req.headers.host;
    return { payment_id: id, mode, amount, amount_halalas: amount * 100, callback_url: `${proto}://${host}/api/pay/callback?pid=${id}` };
  });
  route('POST', '/api/pay/sim/:id/confirm', true, async ({ user, params }) => {
    if (payMode() !== 'sim') throw new HttpError(403, 'الدفع التجريبي غير مفعّل');
    const p = await db.get('SELECT * FROM payments WHERE id=? AND user_id=?', [params.id, user.id]);
    if (!p) throw new HttpError(404, 'غير موجود');
    if (!(await creditPayment(p.id, `sim-${p.id}`))) throw new HttpError(400, 'تمت معالجة هذه العملية');
    return { ok: true, balance: (await db.get('SELECT wallet FROM users WHERE id=?', [user.id])).wallet };
  });
  // العودة من بوابة الدفع: لا نثق بالرابط، نتحقق من المبلغ والحالة من خادم مُيسر بالمفتاح السري
  route('GET', '/api/pay/callback', false, async ({ query, res }) => {
    const go = (ok) => { res.writeHead(302, { location: `/#/wallet?pay=${ok ? 'ok' : 'fail'}` }); res.end(); return undefined; };
    try {
      const p = await db.get('SELECT * FROM payments WHERE id=?', [String(query.pid || '')]);
      const mid = String(query.id || '');
      if (!p || p.provider !== 'moyasar' || !/^[\w-]{8,64}$/.test(mid)) return go(false);
      if (p.status === 'paid') return go(true);
      const r = await (cfg.moyasarFetch || fetch)(`https://api.moyasar.com/v1/payments/${mid}`, { headers: { authorization: 'Basic ' + Buffer.from(cfg.moyasarSecret + ':').toString('base64') } });
      const m = await r.json();
      if (!r.ok || m.status !== 'paid' || m.currency !== 'SAR' || m.amount !== p.amount * 100) return go(false);
      return go(!!(await creditPayment(p.id, mid).catch(() => null)));
    } catch { return go(false); }
  });
  // --- بطاقات شحن الرصيد (10 / 30 / 50 / 100 / 500 ر.س) ---
  // لكل بطاقة: رقم (12 رقماً، يُحفظ ويُبحث به) + رمز أمان (8 أرقام، يُحفظ بصمته ونسخة مشفّرة للتصدير من المشرف العام فقط).
  // تُولَّد غير مفعّلة؛ وعند «التفعيل» تبدأ صلاحية سنة. تُشحن مرة واحدة كاملة (انتهاء الرصيد = حالة «مستخدمة»).
  const VCH_DAYS = 365;
  const vchKey = crypto.createHash('sha256').update('voucher-enc:' + cfg.secret).digest();
  const vchHash = (serial, pin) => crypto.createHmac('sha256', cfg.secret).update(`voucher:${serial}:${pin}`).digest('hex');
  const vchEnc = (pin) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', vchKey, iv); const ct = Buffer.concat([c.update(pin, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'); };
  const vchDec = (b64) => { try { const b = Buffer.from(b64, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', vchKey, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); } catch { return ''; } };
  const digitsOnly = (v) => String(v || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/\D/g, '');
  const fmtSerial = (x) => x.replace(/(\d{4})(?=\d)/g, '$1-');
  const vchStatus = (v) => (v.status === 'active' && v.expires_at && v.expires_at < now() ? 'expired' : v.status);
  const redeemLimit = U.makeLimiter(8, 10 * 60e3), redeemIpLimit = U.makeLimiter(30, 10 * 60e3);
  route('POST', '/api/wallet/redeem', true, async ({ user, body, ip }) => {
    if (!redeemLimit(user.id) || !redeemIpLimit(ip)) throw new HttpError(429, 'محاولات كثيرة، حاول بعد قليل');
    const serial = digitsOnly(body.serial), pin = digitsOnly(body.pin);
    if (serial.length !== 12 || pin.length !== 8) throw new HttpError(400, 'رقم البطاقة 12 رقماً ورمز الأمان 8 أرقام');
    const auto = (await S()).voucher_auto_activate;
    const v = await db.tx(async (t) => {
      let row = await t.get('SELECT * FROM vouchers WHERE serial=?', [serial]);
      if (!row || !U.safeEqual(row.pin_hash, vchHash(serial, pin))) throw new HttpError(400, 'بيانات البطاقة غير صحيحة');
      if (row.status === 'redeemed') throw new HttpError(400, 'هذه البطاقة استُخدمت مسبقاً');
      if (row.status === 'void') throw new HttpError(400, 'هذه البطاقة ملغاة');
      if (row.status === 'inactive') {
        if (!auto) throw new HttpError(400, 'هذه البطاقة غير مفعّلة بعد، تواصل مع البائع');
        // التفعيل التلقائي: تُفعَّل لحظة الشحن (تبدأ صلاحيتها الآن) ثم تُستهلك
        await t.run("UPDATE vouchers SET status='active', activated_at=?, expires_at=? WHERE id=? AND status='inactive'", [now(), now() + 365 * 86400e3, row.id]);
        row = await t.get('SELECT * FROM vouchers WHERE id=?', [row.id]);
      }
      if (row.expires_at < now()) throw new HttpError(400, 'انتهت صلاحية هذه البطاقة');
      const r = await t.run("UPDATE vouchers SET status='redeemed', redeemed_by=?, redeemed_at=? WHERE id=? AND status='active'", [user.id, now(), row.id]);
      if (!r.changes) throw new HttpError(400, 'هذه البطاقة استُخدمت مسبقاً');
      await t.run('UPDATE users SET wallet=wallet+? WHERE id=?', [row.amount, user.id]);
      await t.run("INSERT INTO wallet_tx (id,user_id,amount,kind,ref,created_at) VALUES (?,?,?,'voucher',?,?)", [uid(), user.id, row.amount, `بطاقة شحن ${fmtSerial(serial)}`, now()]);
      return row;
    });
    await msg(user.id, 'تم شحن رصيدك', `أضيف ${v.amount} ر.س إلى محفظتك ببطاقة الشحن.`, '#/wallet');
    return { ok: true, amount: v.amount, balance: (await db.get('SELECT wallet FROM users WHERE id=?', [user.id])).wallet };
  });
  async function activateVouchers(where, params, note) {
    const t = now();
    const r = await db.run(`UPDATE vouchers SET status='active', activated_at=?, expires_at=?, note=COALESCE(NULLIF(?, ''), note) WHERE status='inactive' AND ${where}`, [t, t + VCH_DAYS * 86400e3, note, ...params]);
    return r.changes;
  }
  route('POST', '/api/finance/vouchers/generate', ['finance'], async ({ user, body }) => {
    const amount = U.int(body.amount, 1, 100000, 'فئة البطاقة');
    if (!QUICK_AMOUNTS.includes(amount)) throw new HttpError(400, `الفئات المتاحة: ${QUICK_AMOUNTS.join(' / ')} ر.س`);
    const qty = U.int(body.qty, 1, 500, 'العدد');
    const batch = uid().slice(0, 8), cards = [];
    for (let i = 0; i < qty; i++) {
      for (let tries = 0; tries < 6; tries++) {
        const serial = String(crypto.randomInt(1e11, 1e12)), pin = String(crypto.randomInt(0, 1e8)).padStart(8, '0');
        try {
          await db.run("INSERT INTO vouchers (id,serial,pin_hash,pin_enc,amount,batch,status,created_by,created_at) VALUES (?,?,?,?,?,?,'inactive',?,?)", [uid(), serial, vchHash(serial, pin), vchEnc(pin), amount, batch, user.id, now()]);
          cards.push({ serial: fmtSerial(serial), pin }); break;
        } catch (e) { if (tries === 5 || !/unique|duplicate/i.test(String(e.message))) throw e; }
      }
    }
    if (body.activate) await activateVouchers('batch=?', [batch], '');
    return { batch, amount, cards, activated: !!body.activate };
  });
  route('POST', '/api/finance/vouchers/activate', ['finance'], async ({ body }) => {
    const note = U.str(String(body.note || ''), 0, 120, 'الملاحظة');
    let n = 0;
    if (body.batch) n = await activateVouchers('batch=?', [String(body.batch)], note);
    else if (body.id) n = await activateVouchers('id=?', [String(body.id)], note);
    else throw new HttpError(400, 'حدّد البطاقة أو الدفعة');
    if (!n) throw new HttpError(400, 'لا توجد بطاقات غير مفعّلة هنا');
    return { ok: true, activated: n };
  });
  route('POST', '/api/finance/vouchers/:id/void', ['finance'], async ({ params }) => {
    const r = await db.run("UPDATE vouchers SET status='void' WHERE id=? AND status IN ('inactive','active')", [params.id]);
    if (!r.changes) throw new HttpError(400, 'البطاقة غير متاحة');
    return { ok: true };
  });
  route('GET', '/api/finance/vouchers', ['finance'], async () => {
    const t = now();
    return {
      summary: await db.all("SELECT amount, CASE WHEN status='active' AND expires_at<? THEN 'expired' ELSE status END AS st, COUNT(*) AS n FROM vouchers GROUP BY 1, 2 ORDER BY 1", [t]),
      batches: await db.all("SELECT batch, amount, COUNT(*) AS total, SUM(CASE WHEN status='inactive' THEN 1 ELSE 0 END) AS inactive, MIN(created_at) AS created_at FROM vouchers GROUP BY batch, amount ORDER BY 4 DESC LIMIT 30"),
    };
  });
  // البحث عن بطاقة برقمها (كامل أو جزء منه 4 أرقام فأكثر) وعرض حالتها وصلاحيتها
  // سجل عمليات الشحن والمحفظة لعميل (بالجوال أو الاسم)
  route('GET', '/api/finance/wallet-log', ['finance'], async ({ query }) => {
    let q = String(query.q || '').trim(); if (q.length < 4) throw new HttpError(400, 'اكتب 4 أحرف أو أرقام على الأقل');
    if (/^05\d+$/.test(q)) q = q.slice(1); // 05xxxxxxxx ← 5xxxxxxxx ليطابق +9665…
    const users = await db.all('SELECT id,name,phone,wallet FROM users WHERE phone LIKE ? OR name LIKE ? ORDER BY created_at DESC LIMIT 3', [`%${q}%`, `%${q}%`]);
    for (const u of users) u.txs = await db.all('SELECT amount,kind,ref,created_at FROM wallet_tx WHERE user_id=? ORDER BY created_at DESC LIMIT 100', [u.id]);
    return { items: users };
  });
  route('GET', '/api/finance/vouchers/search', ['finance'], async ({ query }) => {
    const q = digitsOnly(query.q);
    if (q.length < 4) throw new HttpError(400, 'اكتب 4 أرقام على الأقل من رقم البطاقة');
    const rows = await db.all('SELECT v.id,v.serial,v.amount,v.status,v.batch,v.note,v.activated_at,v.expires_at,v.redeemed_at,v.created_at,u.name AS redeemer,u.phone AS redeemer_phone FROM vouchers v LEFT JOIN users u ON u.id=v.redeemed_by WHERE v.serial LIKE ? ORDER BY v.created_at DESC LIMIT 20', [`%${q}%`]);
    return { items: rows.map((r) => ({ ...r, serial: fmtSerial(r.serial), status: vchStatus(r) })) };
  });
  // تصدير البطاقات (رقم + رمز الأمان) لكل فئة — للمشرف العام فقط
  route('POST', '/api/admin/vouchers/export', ['admin'], async ({ user, body }) => {
    const amount = U.int(body.amount, 1, 100000, 'الفئة');
    const mode = body.status === 'all' ? 'all' : 'unused';
    const rows = await db.all(`SELECT serial,pin_enc,status,activated_at,expires_at FROM vouchers WHERE amount=?${mode === 'unused' ? " AND status IN ('inactive','active')" : ''} ORDER BY created_at, serial LIMIT 2000`, [amount]);
    console.log(`[vouchers] export by ${user.id}: ${rows.length} cards of ${amount}`);
    return { amount, mode, count: rows.length, cards: rows.map((r) => ({ serial: fmtSerial(r.serial), pin: vchDec(r.pin_enc), status: vchStatus(r), activated_at: r.activated_at, expires_at: r.expires_at })) };
  });

  // اشتراك خدمة المزاد (package_fee كل package_days يوماً): غير مستردّ. الاشتراك شرط للدخول والمزايدة.
  async function chargeSub(t, userId, s) {
    const r = await t.run('UPDATE users SET wallet=wallet-? WHERE id=? AND wallet>=?', [s.package_fee, userId, s.package_fee]);
    if (!r.changes) return false;
    const cur = (await t.get('SELECT package_until FROM users WHERE id=?', [userId])).package_until || 0;
    const until = Math.max(now(), cur) + s.package_days * 86400e3;
    await t.run('UPDATE users SET package_until=? WHERE id=?', [until, userId]);
    await t.run("INSERT INTO wallet_tx (id,user_id,amount,kind,ref,created_at) VALUES (?,?,?,'package',?,?)", [uid(), userId, -s.package_fee, 'اشتراك خدمة المزاد', now()]);
    return until;
  }
  // يتأكد أن الاشتراك فعّال؛ وإن انتهى وكان التجديد التلقائي مفعّلاً يجدده من المحفظة
  async function ensureSub(t, userId, s) {
    const u = await t.get('SELECT package_until,sub_auto,wallet FROM users WHERE id=?', [userId]);
    if (u.package_until && u.package_until > now()) return;
    if (u.package_until && u.sub_auto !== 0 && (await chargeSub(t, userId, s))) return; // التجديد التلقائي لمن اشترك سابقاً فقط
    throw new HttpError(402, `يلزم اشتراك خدمة المزاد (${s.package_fee} ر.س لكل ${s.package_days} يوماً) وشحن محفظتك أولاً`);
  }
  route('POST', '/api/package/buy', true, async ({ user }) => {
    const s = await S();
    const until = await db.tx((t) => chargeSub(t, user.id, s));
    if (!until) throw new HttpError(402, `رصيدك غير كافٍ، الاشتراك ${s.package_fee} ر.س`);
    await db.run('UPDATE users SET sub_auto=1 WHERE id=?', [user.id]);
    return { package_until: until };
  });
  route('POST', '/api/package/auto', true, async ({ user, body }) => {
    await db.run('UPDATE users SET sub_auto=? WHERE id=?', [body.on === false || body.on === 0 ? 0 : 1, user.id]);
    return { sub_auto: !(body.on === false || body.on === 0) };
  });
  // التجديد التلقائي لمن انتهى اشتراكه وفعّل التجديد وفي محفظته رصيد
  async function renewSubs() {
    const due = await db.all('SELECT id FROM users WHERE package_until IS NOT NULL AND package_until<=? AND sub_auto=1 AND active=1 AND is_bot=0 AND wallet>=(SELECT COALESCE(CAST(value AS INTEGER),30) FROM settings WHERE key=?) LIMIT 50', [now(), 'package_fee']);
    if (!due.length) return;
    const s = await S();
    for (const d of due) {
      const ok = await db.tx((t) => chargeSub(t, d.id, s)).catch(() => false);
      if (ok) await msg(d.id, 'تم تجديد اشتراك المزادات', `خُصم ${s.package_fee} ر.س من محفظتك وتجدد اشتراكك حتى ${new Date(ok + RIYADH).toISOString().slice(0, 10)}. يمكنك إيقاف التجديد من حسابك.`, '#/wallet');
    }
  }
  // عربون المزايدات: يُحجز مع كل مزايدة؛ للفائز يُخصم من سعر السلعة، ولغيره يعود للمحفظة
  async function settleDeposits(t, auctionId, winnerId) {
    const rows = await t.all("SELECT user_id, SUM(amount) AS sum FROM deposits WHERE auction_id=? AND status='held' GROUP BY user_id", [auctionId]);
    let credit = 0; const refunded = [];
    for (const r of rows) {
      if (winnerId && r.user_id === winnerId) {
        credit = r.sum;
        await t.run("UPDATE deposits SET status='applied', settled_at=? WHERE auction_id=? AND user_id=? AND status='held'", [now(), auctionId, r.user_id]);
      } else {
        await t.run('UPDATE users SET wallet=wallet+? WHERE id=?', [r.sum, r.user_id]);
        await t.run("UPDATE deposits SET status='refunded', settled_at=? WHERE auction_id=? AND user_id=? AND status='held'", [now(), auctionId, r.user_id]);
        await t.run("INSERT INTO wallet_tx (id,user_id,amount,kind,auction_id,ref,created_at) VALUES (?,?,?,'bid_refund',?,?,?)", [uid(), r.user_id, r.sum, auctionId, 'استرداد عربون مزايدات', now()]);
        refunded.push({ user_id: r.user_id, sum: r.sum });
      }
    }
    return { credit, refunded };
  }
  const refundAuction = async (auctionId) => {
    const out = await db.tx((t) => settleDeposits(t, auctionId, null));
    for (const r of out.refunded) await msg(r.user_id, 'عاد عربونك إلى محفظتك', `أُلغي المزاد وأُعيد ${r.sum} ر.س إلى محفظتك.`, '#/wallet');
  };

  // ================= المزادات =================
  const photosOf = (a) => { try { return JSON.parse(a.photos); } catch { return []; } };
  function auctionCard(a) {
    const open = a.status === 'open' && a.end_at > now();
    return {
      id: a.id, title: a.title, condition: a.condition, photo: photosOf(a)[0] || null, start_price: a.start_price, price: a.current_price,
      bids_count: a.bids_count, end_at: a.end_at, is_open: open, status: open ? 'open' : a.status === 'open' ? 'closing' : a.status,
      final_price: a.final_price, scope: a.scope || 'city', kind: a.kind || 'auction', list_price: a.list_price || null, disc_type: a.disc_type || null, disc_value: a.disc_value || 0, ship_mode: a.ship_mode || 'legacy', ship_fee: a.ship_fee || 0, qty: a.qty || 1, qty_left: a.qty_left ?? 1, zone_name: a.zone_name, category_name: a.category_name,
    };
  }
  const AUC_SELECT = 'SELECT a.*, z.name AS zone_name, c.name AS category_name FROM auctions a JOIN zones z ON z.id=a.zone_id LEFT JOIN categories c ON c.id=a.category_id';
  const canSee = (u, a) => isStaff(u) || a.seller_id === u.id || a.scope === 'all' || (u.zone_id && u.zone_id === a.zone_id);

  route('GET', '/api/auctions', true, async ({ user, query }) => {
    const scope = query.scope || 'home';
    const q = String(query.q || '').trim().slice(0, 40);
    const zoneWhere = isStaff(user) ? '' : user.zone_id ? " AND (a.zone_id=? OR a.scope='all')" : " AND a.scope='all'", zp = isStaff(user) || !user.zone_id ? [] : [user.zone_id];
    const qWhere = q ? ' AND a.title LIKE ?' : '', qp = q ? [`%${q}%`] : [];
    const needLoc = !isStaff(user) && !user.zone_id && !['mine_selling', 'mine_bidding'].includes(scope);
    let rows;
    if (scope === 'home') {
      const open = await db.all(`${AUC_SELECT} WHERE a.status='open' AND a.end_at>?${zoneWhere}${qWhere} ORDER BY a.end_at ASC LIMIT 60`, [now(), ...zp, ...qp]);
      rows = open;
      if (open.length < 10) {
        const past = await db.all(`${AUC_SELECT} WHERE a.status IN ('sold','no_sale')${zoneWhere}${qWhere} ORDER BY a.end_at DESC LIMIT ?`, [...zp, ...qp, 10 - open.length]);
        rows = open.concat(past);
      }
    } else if (scope === 'past') {
      rows = await db.all(`${AUC_SELECT} WHERE a.status IN ('sold','no_sale')${zoneWhere}${qWhere} ORDER BY a.end_at DESC LIMIT 100 OFFSET ?`, [...zp, ...qp, U.int(query.offset || 0, 0, 100000, 'offset')]);
    } else if (scope === 'mine_selling') {
      rows = await db.all(`${AUC_SELECT} WHERE a.seller_id=? ORDER BY a.created_at DESC LIMIT 100`, [user.id]);
    } else if (scope === 'mine_bidding') {
      rows = await db.all(`${AUC_SELECT} WHERE a.id IN (SELECT auction_id FROM entries WHERE user_id=?) ORDER BY a.end_at DESC LIMIT 100`, [user.id]);
    } else throw new HttpError(400, 'نطاق غير صحيح');
    return { items: rows.map(auctionCard), ...(needLoc ? { need_location: true } : {}) };
  });

  // ---- عرض عام للزوار (بدون تسجيل دخول): قراءة فقط، بلا بيانات شخصية ----
  route('GET', '/api/public/auctions', false, async ({ query }) => {
    const q = String(query.q || '').trim().slice(0, 40);
    const zone = String(query.zone || '').trim().slice(0, 40);
    const zw = zone ? ' AND a.zone_id=?' : '', zp = zone ? [zone] : [];
    const qw = q ? ' AND a.title LIKE ?' : '', qp = q ? [`%${q}%`] : [];
    let rows = await db.all(`${AUC_SELECT} WHERE a.status='open' AND a.end_at>?${zw}${qw} ORDER BY a.end_at ASC LIMIT 60`, [now(), ...zp, ...qp]);
    if (rows.length < 10) rows = rows.concat(await db.all(`${AUC_SELECT} WHERE a.status IN ('sold','no_sale')${zw}${qw} ORDER BY a.end_at DESC LIMIT ?`, [...zp, ...qp, 10 - rows.length]));
    return { items: rows.map(auctionCard) };
  });
  route('GET', '/api/public/auctions/:id', false, async ({ params }) => {
    const a = await db.get(`${AUC_SELECT} WHERE a.id=?`, [params.id]);
    if (!a) throw new HttpError(404, 'غير موجود');
    const bids = await db.all('SELECT b.amount,b.created_at,u.name FROM bids b JOIN users u ON u.id=b.user_id WHERE b.auction_id=? ORDER BY b.amount DESC, b.created_at ASC LIMIT 40', [a.id]);
    const seller = await db.get('SELECT name FROM users WHERE id=?', [a.seller_id]);
    return {
      ...auctionCard(a), description: a.description, photos: photosOf(a), shipping_by: a.shipping_by, ship_days: a.ship_days || null, carrier_name: a.carrier_name || null, min_increment: a.min_increment, start_at: a.start_at,
      seller_name: cleanName(seller?.name), seller_rating: await ratingSummary(a.seller_id, 'seller'), server_now: now(),
      bids: bids.map((b, i) => ({ rank: i + 1, label: cleanName(b.name), amount: b.amount, at: b.created_at })),
    };
  });

  const shipText = (a) => a.ship_mode === 'free' ? 'الشحن مجاني (على البائع)' : a.ship_mode === 'paid' ? `الشحن على المشتري بمبلغ ${a.ship_fee} ر.س${a.carrier_name ? ` عبر ${a.carrier_name}` : ''}${a.ship_days ? ` خلال ${a.ship_days} أيام تقريباً` : ''}` : a.ship_mode === 'none' ? 'منتج رقمي: يُسلَّم عبر الرسائل بلا شحن' : `الشحن ${a.shipping_by === 'seller' ? 'على البائع' : 'على المشتري'}`;
  async function auctionDetail(a, user) {
    const s = await S();
    const entry = await db.get('SELECT * FROM entries WHERE auction_id=? AND user_id=?', [a.id, user.id]);
    const bids = await db.all('SELECT b.amount,b.created_at,b.user_id,u.name FROM bids b JOIN users u ON u.id=b.user_id WHERE b.auction_id=? ORDER BY b.amount DESC, b.created_at ASC LIMIT 40', [a.id]);
    const seller = await db.get('SELECT name FROM users WHERE id=?', [a.seller_id]);
    const open = a.status === 'open' && a.end_at > now();
    const isSeller = a.seller_id === user.id;
    const isTop = a.top_bidder_id === user.id;
    // بيانات الطرف الآخر تظهر بعد إغلاق المزاد بالبيع (يتحكم بها المشرف: reveal_at_close)
    let contact = null;
    if (s.reveal_at_close && a.status === 'sold' && (isSeller || isTop)) {
      const other = await db.get('SELECT name,phone FROM users WHERE id=?', [isSeller ? a.top_bidder_id : a.seller_id]);
      if (other) contact = { role: isSeller ? 'buyer' : 'seller', name: other.name, phone: other.phone };
    }
    const order = a.status === 'sold' && (isSeller || isTop || isStaff(user)) ? await db.get('SELECT id,status FROM orders WHERE auction_id=? ORDER BY created_at DESC', [a.id]) : null;
    const my_orders = a.kind === 'fixed' ? await db.all(`SELECT id,status,qty,price FROM orders WHERE auction_id=? AND ${isSeller ? '1=1' : 'buyer_id=?'} ORDER BY created_at DESC LIMIT 20`, isSeller ? [a.id] : [a.id, user.id]) : [];
    return {
      ...auctionCard(a), description: a.description, photos: photosOf(a), shipping_by: a.shipping_by, ship_days: a.ship_days || null, carrier_name: a.carrier_name || null, carrier_phone: a.carrier_phone || null, min_increment: a.min_increment, duration_min: a.duration_min,
      seller_rating: await ratingSummary(a.seller_id, 'seller'),
      start_at: a.start_at, seller_name: seller?.name, is_seller: isSeller, server_now: now(),
      next_min: a.bids_count ? a.current_price + a.min_increment : a.start_price,
      entered: !!entry, bid_deposit: s.bid_deposit, my_deposit: (await db.get("SELECT COALESCE(SUM(amount),0) AS v FROM deposits WHERE auction_id=? AND user_id=? AND status IN ('held','applied')", [a.id, user.id])).v,
      is_top: isTop, has_package: !!(user.package_until && user.package_until > now()), package_fee: s.package_fee, package_days: s.package_days, wallet: user.wallet,
      is_winner: a.status === 'sold' && isTop, order, my_orders,
      bids: bids.map((b, i) => ({ rank: i + 1, label: b.user_id === user.id ? 'أنت' : (s.show_full_names ? String(b.name || '') : cleanName(b.name)), amount: b.amount, at: b.created_at, mine: b.user_id === user.id })),
      can_bid: open && !isSeller && !!entry,
      can_close: open && isSeller && a.bids_count > 0, can_cancel: open && isSeller && a.bids_count === 0, contact,
    };
  }
  route('GET', '/api/auctions/:id', true, async ({ user, params }) => {
    const a = await db.get(`${AUC_SELECT} WHERE a.id=?`, [params.id]);
    if (!a || a.status === 'removed') throw new HttpError(404, 'المزاد غير موجود');
    if (!canSee(user, a)) throw new HttpError(403, 'هذا المزاد خارج نطاق موقعك');
    return auctionDetail(a, user);
  });

  route('POST', '/api/auctions', true, async ({ user, body, ip, req }) => {
    await assertNotBanned(ip, req.headers['x-device']);
    const s = await S();
    const v = await verStatus(user.id);
    if (v.seller.status !== 'approved') throw new HttpError(403, 'يجب توثيق حسابك كبائع أولاً');
    const fresh = await db.get('SELECT * FROM users WHERE id=?', [user.id]);
    if (!fresh.iban) throw new HttpError(400, 'أضف رقم الآيبان في حسابك لاستلام المبلغ');
    if (!fresh.zone_id) throw new HttpError(400, 'فعّل موقعك أولاً ليُعرض المزاد لأهل مدينتك');
    const title = U.str(body.title, 3, 80, 'عنوان السلعة'), description = U.str(body.description, 10, 1500, 'وصف السلعة');
    const kind = body.kind === 'fixed' ? 'fixed' : 'auction';
    let start_price, list_price = null, disc_type = null, disc_value = 0, duration;
    if (kind === 'fixed') {
      list_price = U.int(body.list_price ?? body.start_price, 1, 10000000, 'سعر السلعة');
      disc_type = ['pct', 'amount'].includes(body.disc_type) ? body.disc_type : null;
      if (disc_type) {
        disc_value = U.int(body.disc_value, 1, disc_type === 'pct' ? 90 : Math.max(1, list_price - 1), disc_type === 'pct' ? 'نسبة الخصم (%)' : 'مبلغ الخصم');
        start_price = disc_type === 'pct' ? Math.round(list_price * (100 - disc_value) / 100) : list_price - disc_value;
        if (start_price < 1) throw new HttpError(400, 'الخصم أكبر من السعر');
      } else start_price = list_price;
      duration = 0;
    } else {
      start_price = U.int(body.start_price, 1, 10000000, 'سعر بداية المزاد');
      duration = U.int(body.duration_min, s.min_minutes, s.max_minutes, 'مدة المزاد (دقائق)');
    }
    const qty = kind === 'fixed' ? U.int(body.qty ?? 1, 1, 1000, 'الكمية المتوفرة') : 1;
    let ship_mode, ship_fee = 0, carrier_name = null, carrier_phone = null, ship_days = null;
    if (body.category_id === 'digital') ship_mode = 'none';
    else if (body.ship_mode === 'free') ship_mode = 'free';
    else if (body.ship_mode === 'paid') {
      ship_mode = 'paid';
      ship_fee = U.int(body.ship_fee, 1, 10000, 'مبلغ الشحن');
      carrier_name = U.str(body.carrier_name, 2, 40, 'اسم شركة الشحن');
      carrier_phone = String(body.carrier_phone || '').trim();
      if (!/^[0-9+\s-]{6,20}$/.test(carrier_phone)) throw new HttpError(400, 'رقم هاتف شركة الشحن غير صحيح');
      ship_days = U.int(body.ship_days, 1, 5, 'مدة الشحن (أيام)');
    } else ship_mode = 'legacy';
    const shipping_by = ship_mode === 'paid' ? 'buyer' : ship_mode === 'legacy' ? (body.shipping_by === 'seller' ? 'seller' : 'buyer') : 'seller';
    const condition = body.condition === 'new' ? 'new' : 'used';
    const cat = body.category_id ? await db.get('SELECT id FROM categories WHERE id=? AND active=1', [String(body.category_id)]) : null;
    if (!cat) throw new HttpError(400, 'اختر التصنيف');
    const photos = U.arr(body.photos, 5);
    if (!photos.length || photos.some((p) => !/^\/uploads\/public\/[\w.-]+$/.test(p))) throw new HttpError(400, 'أرفق صورة واحدة على الأقل (حتى 5 صور)');
    const open = await db.get("SELECT COUNT(*) AS n FROM auctions WHERE seller_id=? AND status='open'", [user.id]);
    if (open.n >= 20) throw new HttpError(400, 'وصلت للحد الأعلى من المزادات المفتوحة');
    const id = uid(), t = now();
    await db.run(
      `INSERT INTO auctions (id,seller_id,zone_id,category_id,title,description,condition,photos,start_price,current_price,min_increment,duration_min,start_at,end_at,shipping_by,scope,created_at,kind,ship_mode,ship_fee,carrier_name,carrier_phone,ship_days,list_price,disc_type,disc_value,qty,qty_left)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, user.id, fresh.zone_id, cat.id, title, description, condition, JSON.stringify(photos), start_price, start_price, s.min_increment, duration, t, kind === 'fixed' ? t + 365 * 86400e3 : t + duration * 60e3, shipping_by, body.audience === 'all' ? 'all' : 'city', t, kind, ship_mode, ship_fee, carrier_name, carrier_phone, ship_days, list_price, disc_type, disc_value, qty, qty]);
    await recordDevice(user.id, ip, req.headers['x-device']);
    return { id };
  });

  route('POST', '/api/auctions/:id/cancel', true, async ({ user, params }) => {
    const a = await db.get('SELECT * FROM auctions WHERE id=?', [params.id]);
    if (!a || a.seller_id !== user.id) throw new HttpError(404, 'المزاد غير موجود');
    if (a.status !== 'open' || (a.kind !== 'fixed' && a.bids_count > 0)) throw new HttpError(400, 'لا يمكن إلغاء مزاد عليه مزايدات');
    await db.run("UPDATE auctions SET status='cancelled' WHERE id=?", [a.id]);
    return { ok: true };
  });

  // إغلاق المزاد مبكراً من البائع: يُباع للأعلى مزايدة الآن
  route('POST', '/api/auctions/:id/close', true, async ({ user, params }) => {
    const a = await db.get('SELECT * FROM auctions WHERE id=?', [params.id]);
    if (!a || a.seller_id !== user.id) throw new HttpError(404, 'المزاد غير موجود');
    if (a.status !== 'open' || a.end_at <= now()) throw new HttpError(400, 'المزاد مغلق بالفعل');
    if (!a.bids_count) throw new HttpError(400, 'لا توجد مزايدات. يمكنك إلغاء المزاد بدلاً من إغلاقه');
    await db.run("UPDATE auctions SET end_at=? WHERE id=? AND status='open'", [now(), a.id]);
    await closeExpired();
    const f = await db.get('SELECT status FROM auctions WHERE id=?', [a.id]);
    return { ok: true, status: f.status };
  });

  // الدخول للمزاد: قبول شروط الشحن ثم دفع رسوم الصالة (أو مجاناً بالباقة)
  route('POST', '/api/auctions/:id/enter', true, async ({ user, params, body, ip, req }) => {
    await assertNotBanned(ip, req.headers['x-device']);
    if (user.bid_ban_until && user.bid_ban_until > now()) throw new HttpError(403, `أنت موقوف عن دخول المزادات والمزايدة حتى ${new Date(user.bid_ban_until + RIYADH).toISOString().slice(0, 10)} بسبب عدم دفع مزاد سابق`);
    const a = await db.get('SELECT * FROM auctions WHERE id=?', [params.id]);
    if (!a || a.status !== 'open' || a.end_at <= now()) throw new HttpError(400, 'المزاد غير متاح');
    if (!canSee(user, a)) throw new HttpError(403, 'هذا المزاد خارج نطاق موقعك');
    if (a.kind === 'fixed') throw new HttpError(400, 'هذا عرض بيع مباشر وليس مزاداً، استخدم زر الشراء');
    if (a.seller_id === user.id) throw new HttpError(400, 'لا يمكنك دخول مزادك');
    if ((await verStatus(user.id)).bidder.status !== 'approved') throw new HttpError(403, 'يجب توثيق حسابك للمزايدة أولاً');
    const ex = await db.get('SELECT 1 AS x FROM entries WHERE auction_id=? AND user_id=?', [a.id, user.id]);
    if (ex) return { ok: true, already: true };
    if (body.accept_shipping !== true) throw new HttpError(400, `يجب الموافقة على شروط الشحن للدخول: ${shipText(a)}`);
    const s = await S();
    await db.tx(async (t) => {
      await ensureSub(t, user.id, s);
      await t.run("INSERT INTO entries (id,auction_id,user_id,fee,via,created_at) VALUES (?,?,?,0,'sub',?)", [uid(), a.id, user.id, now()]);
    });
    await recordDevice(user.id, ip, req.headers['x-device']);
    return { ok: true };
  });

  route('POST', '/api/auctions/:id/bid', true, async ({ user, params, body, ip, req }) => {
    if (!bidLimit(user.id)) throw new HttpError(429, 'مهلاً، مزايدات كثيرة');
    await assertNotBanned(ip, req.headers['x-device']);
    const amount = U.int(body.amount, 1, 100000000, 'مبلغ المزايدة');
    if (user.bid_ban_until && user.bid_ban_until > now()) throw new HttpError(403, `أنت موقوف عن دخول المزادات والمزايدة حتى ${new Date(user.bid_ban_until + RIYADH).toISOString().slice(0, 10)} بسبب عدم دفع مزاد سابق`);

    const s = await S();
    const out = await db.tx(async (t) => {
      const a = await t.get('SELECT * FROM auctions WHERE id=?', [params.id]);
      if (!a || a.status !== 'open' || a.end_at <= now()) throw new HttpError(400, 'انتهى المزاد');
      if (a.seller_id === user.id) throw new HttpError(400, 'لا يمكنك المزايدة على مزادك');
      const en = await t.get('SELECT * FROM entries WHERE auction_id=? AND user_id=?', [a.id, user.id]);
      if (!en) throw new HttpError(403, 'ادخل المزاد أولاً');
      await ensureSub(t, user.id, s);
      if (a.top_bidder_id === user.id) throw new HttpError(400, 'مزايدتك هي الأعلى حالياً');
      const min = a.bids_count ? a.current_price + a.min_increment : a.start_price;
      if (amount < min) throw new HttpError(400, `أقل مزايدة مسموحة ${min} ر.س`);
      await t.run('UPDATE entries SET bids_used=bids_used+1 WHERE id=?', [en.id]);
      if (s.bid_deposit > 0) {
        const r = await t.run('UPDATE users SET wallet=wallet-? WHERE id=? AND wallet>=?', [s.bid_deposit, user.id, s.bid_deposit]);
        if (!r.changes) throw new HttpError(402, `رصيدك لا يكفي لعربون المزايدة (${s.bid_deposit} ر.س). اشحن محفظتك`);
        await t.run("INSERT INTO wallet_tx (id,user_id,amount,kind,auction_id,ref,created_at) VALUES (?,?,?,'bid_deposit',?,?,?)", [uid(), user.id, -s.bid_deposit, a.id, 'عربون مزايدة', now()]);
        await t.run("INSERT INTO deposits (id,auction_id,user_id,amount,status,created_at) VALUES (?,?,?,?,'held',?)", [uid(), a.id, user.id, s.bid_deposit, now()]);
      }
      await t.run('INSERT INTO bids (id,auction_id,user_id,amount,created_at) VALUES (?,?,?,?,?)', [uid(), a.id, user.id, amount, now()]);
      await t.run('UPDATE auctions SET current_price=?, bids_count=bids_count+1, top_bidder_id=? WHERE id=?', [amount, user.id, a.id]);
      return { prev: a.top_bidder_id, title: a.title, id: a.id, seller: a.seller_id };
    });
    if (out.prev && out.prev !== user.id) ping(out.prev, 'تم تجاوز مزايدتك', `«${out.title}» وصل ${amount} ر.س`, `#/a/${out.id}`);
    ping(out.seller, 'مزايدة جديدة على مزادك', `«${out.title}» وصل ${amount} ر.س`, `#/a/${out.id}`);
    return auctionDetail(await db.get(`${AUC_SELECT} WHERE a.id=?`, [out.id]), user);
  });

  // شراء مباشر لعرض بيع بسعر ثابت (بدون مزايدة)
  route('POST', '/api/auctions/:id/buy', true, async ({ user, params, body, ip, req }) => {
    await assertNotBanned(ip, req.headers['x-device']);
    if (user.bid_ban_until && user.bid_ban_until > now()) throw new HttpError(403, 'أنت موقوف مؤقتاً بسبب عدم دفع طلب سابق');
    const a = await db.get('SELECT * FROM auctions WHERE id=?', [params.id]);
    if (!a || a.kind !== 'fixed' || a.status !== 'open') throw new HttpError(400, 'العرض غير متاح');
    if (!canSee(user, a)) throw new HttpError(403, 'هذا العرض خارج نطاق موقعك');
    if (a.seller_id === user.id) throw new HttpError(400, 'لا يمكنك شراء عرضك');
    if ((await verStatus(user.id)).bidder.status !== 'approved') throw new HttpError(403, 'يجب توثيق حسابك للشراء أولاً');
    if (body.accept_shipping !== true) throw new HttpError(400, `يجب الموافقة على شروط الشحن: ${shipText(a)}`);
    const s = await S();
    const qty = U.int(body.qty ?? 1, 1, Math.max(1, a.qty_left ?? 1), 'الكمية');
    if ((a.qty_left ?? 1) < qty) throw new HttpError(400, `المتوفر ${a.qty_left} فقط`);
    const total = a.current_price * qty;
    const commission = s.commission_on ? Math.round((total * s.commission_pct) / 100) : 0;
    const ship = a.ship_mode === 'paid' ? a.ship_fee : 0, oid = uid();
    await db.tx(async (t) => {
      const r = await t.run("UPDATE auctions SET qty_left=qty_left-?, status=CASE WHEN qty_left-?<=0 THEN 'sold' ELSE 'open' END, final_price=?, top_bidder_id=?, bids_count=bids_count+1 WHERE id=? AND status='open' AND qty_left>=?", [qty, qty, a.current_price, user.id, a.id, qty]);
      if (!r.changes) throw new HttpError(409, 'نفدت الكمية أو سبقك مشتري آخر');
      await t.run('INSERT INTO orders (id,auction_id,buyer_id,seller_id,price,credit,commission,payout,pay_due_at,created_at,ship_fee,qty) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        [oid, a.id, user.id, a.seller_id, total, 0, commission, total - commission + ship, now() + s.pay_hours * 3600e3, now(), ship, qty]);
    });
    await recordDevice(user.id, ip, req.headers['x-device']);
    await msg(a.seller_id, 'تم بيع سلعتك', `«${a.title}»${qty > 1 ? ` × ${qty}` : ''} بمبلغ ${total} ر.س${ship ? ` + شحن ${ship} ر.س` : ''}. بانتظار دفع المشتري.${a.qty_left - qty > 0 ? ` المتبقي: ${a.qty_left - qty}.` : ' نفدت الكمية وأُغلق الإعلان.'}`, `#/o/${oid}`);
    await msg(user.id, 'تم طلبك', `«${a.title}»${qty > 1 ? ` × ${qty}` : ''}: المطلوب ${total + ship} ر.س. ادفع للمنصة خلال ${s.pay_hours} ساعة.`, `#/o/${oid}`);
    return { order_id: oid };
  });

  route('POST', '/api/auctions/:id/report', true, async ({ user, params, body }) => {
    const a = await db.get('SELECT id,seller_id FROM auctions WHERE id=?', [params.id]);
    if (!a) throw new HttpError(404, 'المزاد غير موجود');
    if (await db.get("SELECT 1 AS x FROM tickets WHERE user_id=? AND auction_id=? AND kind='report'", [user.id, a.id])) throw new HttpError(400, 'سبق أن أبلغت عن هذا المزاد');
    await db.run("INSERT INTO tickets (id,user_id,kind,auction_id,text,created_at) VALUES (?,?,'report',?,?,?)", [uid(), user.id, a.id, U.str(body.reason, 3, 500, 'سبب البلاغ'), now()]);
    return { ok: true };
  });

  // ---------- إغلاق المزادات وتحويلها إلى طلبات شراء ----------
  async function closeExpired() {
    const due = await db.all("SELECT id FROM auctions WHERE status='open' AND end_at<=?", [now()]);
    const s = due.length ? await S() : null;
    for (const d of due) {
      const res = await db.tx(async (t) => {
        const a = await t.get('SELECT * FROM auctions WHERE id=?', [d.id]);
        if (!a || a.status !== 'open') return null;
        if (!a.bids_count || !a.top_bidder_id) { await t.run("UPDATE auctions SET status='no_sale' WHERE id=?", [a.id]); await settleDeposits(t, a.id, null); return { a, none: true }; }
        const commission = s.commission_on ? Math.round((a.current_price * s.commission_pct) / 100) : 0;
        const oid = uid();
        const st = await settleDeposits(t, a.id, a.top_bidder_id);
        const credit = Math.min(st.credit, a.current_price);
        if (st.credit > credit) { // عربون زاد عن السعر (حالة نادرة): يعود الفرق
          await t.run('UPDATE users SET wallet=wallet+? WHERE id=?', [st.credit - credit, a.top_bidder_id]);
          await t.run("INSERT INTO wallet_tx (id,user_id,amount,kind,auction_id,ref,created_at) VALUES (?,?,?,'bid_refund',?,?,?)", [uid(), a.top_bidder_id, st.credit - credit, a.id, 'فائض العربون', now()]);
        }
        await t.run("UPDATE auctions SET status='sold', final_price=? WHERE id=?", [a.current_price, a.id]);
        await t.run('INSERT INTO orders (id,auction_id,buyer_id,seller_id,price,credit,commission,payout,pay_due_at,created_at,ship_fee) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          [oid, a.id, a.top_bidder_id, a.seller_id, a.current_price, credit, commission, a.current_price - commission + (a.ship_mode === 'paid' ? a.ship_fee : 0), now() + s.pay_hours * 3600e3, now(), a.ship_mode === 'paid' ? a.ship_fee : 0]);
        return { a, oid, credit, refunded: st.refunded };
      });
      if (!res) continue;
      for (const r of res.refunded || []) await msg(r.user_id, 'عاد عربونك إلى محفظتك', `انتهى مزاد «${res.a.title}» ولم يثبت عليك، وأُعيد ${r.sum} ر.س إلى محفظتك.`, '#/wallet');
      if (res.none) { await msg(res.a.seller_id, 'انتهى مزادك بدون مزايدات', `«${res.a.title}» انتهى دون مزايدين، يمكنك إعادة عرضه.`, `#/a/${res.a.id}`); continue; }
      await msg(res.a.top_bidder_id, '🎉 ثبت عليك المزاد', `«${res.a.title}» بمبلغ ${res.a.current_price} ر.س${res.credit ? ` (خُصم منها عربونك ${res.credit} ر.س، والمتبقي ${res.a.current_price - res.credit} ر.س)` : ''}. ادفع خلال ${s.pay_hours} ساعة وإلا تُسجَّل عليك مخالفة.`, `#/o/${res.oid}`);
      await msg(res.a.seller_id, 'تم بيع سلعتك', `«${res.a.title}» بمبلغ ${res.a.current_price} ر.س. بانتظار دفع المشتري.`, `#/o/${res.oid}`);
    }
    await renewSubs();
    // طلبات لم تُدفع في المهلة: مخالفة على المشتري
    const late = await db.all("SELECT o.*, a.title FROM orders o JOIN auctions a ON a.id=o.auction_id WHERE o.status='pending_payment' AND o.pay_due_at<=?", [now()]);
    for (const o of late) {
      const r = await db.run("UPDATE orders SET status='defaulted' WHERE id=? AND status='pending_payment'", [o.id]);
      if (!r.changes) continue;
      await db.run("UPDATE auctions SET qty_left=qty_left+?, status='open' WHERE id=? AND kind='fixed' AND status IN ('open','sold')", [o.qty || 1, o.auction_id]); // تعود الكمية للإعلان
      await db.run('UPDATE users SET violations=violations+1 WHERE id=?', [o.buyer_id]);
      const ss = s || (await S());
      if (ss.default_suspend_days > 0) await db.run('UPDATE users SET bid_ban_until=? WHERE id=?', [now() + ss.default_suspend_days * 86400e3, o.buyer_id]);
      const b = await db.get('SELECT violations FROM users WHERE id=?', [o.buyer_id]);
      const lim = (s || (await S())).violations_ban;
      await msg(o.buyer_id, 'مخالفة: عدم الدفع', `لم تدفع قيمة «${o.title}» بعد إغلاق المزاد، وبذلك أخرجت المزايدين الآخرين وأضررت بالبائع. صودر عربونك${o.credit ? ` (${o.credit} ر.س)` : ''} ولا يعود إليك، وأُوقفت عن دخول المزادات والمزايدة ${ss.default_suspend_days} أيام. مخالفات حسابك: ${b.violations}.`, `#/o/${o.id}`);
      await msg(o.seller_id, 'لم يدفع المشتري', `لم يدفع المشتري قيمة «${o.title}»، يمكنك إعادة عرض السلعة.${o.credit ? ' عربونه مصادَر وللمنصة قرار تحويله لك أو الاحتفاظ به.' : ''}`, `#/o/${o.id}`);
      if (b.violations >= lim) await db.run("UPDATE users SET active=0, ban_reason='تكرار عدم الدفع بعد ثبوت المزاد' WHERE id=?", [o.buyer_id]);
    }
  }

  // ================= الطلبات (ما بعد المزاد) =================
  const STAGES = ['pending_payment', 'payment_review', 'paid', 'shipped', 'received', 'released'];
  // ---- التقييمات والمحادثة ----
  const chatLimit = U.makeLimiter(20, 60e3);
  async function ratingSummary(userId, role) {
    const r = await db.get('SELECT COUNT(*) AS n, AVG(s1) AS a1, AVG(s2) AS a2, AVG(s3) AS a3, AVG(avg) AS a FROM ratings WHERE ratee_id=? AND role=?', [userId, role]);
    const f = (x) => (x == null ? null : Math.round(Number(x) * 10) / 10);
    return { count: r.n, avg: f(r.a), s1: f(r.a1), s2: f(r.a2), s3: f(r.a3) };
  }
  const RATE_OK = { seller: ['received', 'released'], buyer: ['received', 'released', 'defaulted'] }; // مفتاحها دور المُقيَّم
  async function orderExtras(o, mine, user) {
    if (mine === 'staff') return { chat_unread: 0 };
    const rated = await db.get('SELECT s1,s2,s3,comment FROM ratings WHERE order_id=? AND rater_id=?', [o.id, user.id]);
    const ratee = mine === 'buyer' ? 'seller' : 'buyer';
    const otherId = mine === 'buyer' ? o.seller_id : o.buyer_id;
    return {
      can_rate: !rated && RATE_OK[ratee].includes(o.status), my_rating: rated || null, rate_role: ratee,
      other_rating: await ratingSummary(otherId, ratee),
      chat_unread: (await db.get('SELECT COUNT(*) AS n FROM chat_msgs WHERE order_id=? AND sender_id<>? AND read=0', [o.id, user.id])).n,
    };
  }
  route('POST', '/api/orders/:id/rate', true, async ({ user, params, body }) => {
    const o = await myOrder(user, params.id);
    if (o.buyer_id !== user.id && o.seller_id !== user.id) throw new HttpError(403, 'غير مسموح');
    const ratee = o.buyer_id === user.id ? 'seller' : 'buyer';
    if (!RATE_OK[ratee].includes(o.status)) throw new HttpError(400, ratee === 'seller' ? 'يمكنك تقييم البائع بعد استلام السلعة' : 'يمكنك تقييم المشتري بعد الاستلام');
    const star = (v, n) => U.int(v, 1, 5, n);
    const s1 = star(body.s1, ratee === 'seller' ? 'سرعة الشحن' : 'سرعة الدفع'), s2 = star(body.s2, ratee === 'seller' ? 'جودة المنتج' : 'حسن التعامل');
    const s3 = ratee === 'seller' ? star(body.s3, 'جودة التغليف') : null;
    const comment = String(body.comment || '').trim().slice(0, 300);
    const avg = (s1 + s2 + (s3 || 0)) / (s3 ? 3 : 2);
    try {
      await db.run('INSERT INTO ratings (id,order_id,rater_id,ratee_id,role,s1,s2,s3,avg,comment,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [uid(), o.id, user.id, ratee === 'seller' ? o.seller_id : o.buyer_id, ratee, s1, s2, s3, avg, comment, now()]);
    } catch { throw new HttpError(400, 'سبق أن قيّمت هذا الطلب'); }
    await msg(ratee === 'seller' ? o.seller_id : o.buyer_id, 'وصلك تقييم جديد', `قيّمك الطرف الآخر بمتوسط ${avg.toFixed(1)} من 5.`, `#/o/${o.id}`);
    return { ok: true, avg };
  });
  route('GET', '/api/users/:id/rating', true, async ({ params }) => ({ as_seller: await ratingSummary(params.id, 'seller'), as_buyer: await ratingSummary(params.id, 'buyer') }));
  const chatOrder = async (user, id) => {
    const o = await myOrder(user, id);
    return { o, staff: o.buyer_id !== user.id && o.seller_id !== user.id };
  };
  route('GET', '/api/orders/:id/chat', true, async ({ user, params }) => {
    const { o, staff } = await chatOrder(user, params.id);
    if (!staff) await db.run('UPDATE chat_msgs SET read=1 WHERE order_id=? AND sender_id<>?', [o.id, user.id]);
    const rows = await db.all('SELECT id,sender_id,text,created_at FROM chat_msgs WHERE order_id=? ORDER BY created_at ASC LIMIT 300', [o.id]);
    return { items: rows.map((m) => ({ id: m.id, mine: m.sender_id === user.id, from: m.sender_id === o.buyer_id ? 'buyer' : 'seller', text: m.text, at: m.created_at })), read_only: staff };
  });
  route('POST', '/api/orders/:id/chat', true, async ({ user, params, body }) => {
    const { o, staff } = await chatOrder(user, params.id);
    if (staff) throw new HttpError(403, 'المحادثة بين البائع والمشتري فقط');
    if (!chatLimit(user.id)) throw new HttpError(429, 'مهلاً، رسائل كثيرة');
    const text = U.str(body.text, 1, 800, 'الرسالة');
    await db.run('INSERT INTO chat_msgs (id,order_id,sender_id,text,created_at) VALUES (?,?,?,?,?)', [uid(), o.id, user.id, text, now()]);
    const other = o.buyer_id === user.id ? o.seller_id : o.buyer_id;
    const t = await db.get('SELECT title FROM auctions WHERE id=?', [o.auction_id]);
    ping(other, 'رسالة جديدة', `بخصوص «${t?.title || 'طلبك'}»: ${text.slice(0, 60)}`, `#/o/${o.id}`);
    return { ok: true };
  });
  async function orderView(o, user) {
    const a = await db.get('SELECT title,photos,shipping_by,zone_id,ship_mode,ship_fee,carrier_name,carrier_phone,ship_days,category_id,kind FROM auctions WHERE id=?', [o.auction_id]);
    const buyer = (await db.get('SELECT name,phone FROM users WHERE id=?', [o.buyer_id])) || { name: 'حساب محذوف', phone: '' };
    const seller = (await db.get('SELECT name,phone,iban FROM users WHERE id=?', [o.seller_id])) || { name: 'حساب محذوف', phone: '', iban: '' };
    const mine = user.id === o.buyer_id ? 'buyer' : user.id === o.seller_id ? 'seller' : 'staff';
    const s = await S();
    return {
      id: o.id, auction_id: o.auction_id, title: a.title, photo: photosOf(a)[0] || null, shipping_by: a.shipping_by, price: o.price, forfeit_to: o.forfeit_to || null, credit: o.credit || 0, ship_fee: o.ship_fee || 0, qty: o.qty || 1, unit_price: Math.round(o.price / (o.qty || 1)), ship_mode: a.ship_mode, carrier_name: a.carrier_name, carrier_phone: a.carrier_phone, ship_days: a.ship_days, kind: a.kind, digital: a.category_id === 'digital', due: o.price - (o.credit || 0) + (o.ship_fee || 0), status: o.status,
      stage: STAGES.indexOf(o.status), me: mine, pay_due_at: o.pay_due_at, pay_ref: o.pay_ref, pay_photo: o.pay_photo, paid_at: o.paid_at,
      carrier: o.carrier, waybill: o.waybill, eta: o.eta, shipped_at: o.shipped_at, received_at: o.received_at, receive_photo: o.receive_photo,
      release_at: o.release_at, released_at: o.released_at, payout_ref: o.payout_ref, commission: mine !== 'buyer' ? o.commission : undefined,
      payout: mine !== 'buyer' ? o.payout : undefined, bank_info: s.bank_info, created_at: o.created_at,
      buyer_name: mine === 'buyer' || s.reveal_at_close ? buyer.name : cleanName(buyer.name), seller_name: seller.name,
      // بيانات التواصل: بعد إغلاق المزاد (الافتراضي) أو بعد الدفع فقط، حسب إعداد المشرف reveal_at_close
      contact: (s.reveal_at_close ? ['pending_payment', 'payment_review', 'paid', 'shipped', 'received', 'released'] : ['paid', 'shipped', 'received', 'released']).includes(o.status) && mine !== 'staff' ? (mine === 'buyer' ? { name: seller.name, phone: seller.phone } : { name: buyer.name, phone: buyer.phone }) : null,
      ...(await orderExtras(o, mine, user)),
      invoices: await db.all('SELECT id,no,kind FROM invoices WHERE order_id=? AND (user_id=? OR ?)', [o.id, user.id, isStaff(user) ? 1 : 0]),
    };
  }
  async function myOrder(user, id, role) {
    const o = await db.get('SELECT * FROM orders WHERE id=?', [id]);
    if (!o) throw new HttpError(404, 'الطلب غير موجود');
    if (role === 'buyer' && o.buyer_id !== user.id) throw new HttpError(403, 'غير مسموح');
    if (role === 'seller' && o.seller_id !== user.id) throw new HttpError(403, 'غير مسموح');
    if (!role && o.buyer_id !== user.id && o.seller_id !== user.id && !isStaff(user)) throw new HttpError(403, 'غير مسموح');
    return o;
  }
  route('GET', '/api/orders', true, async ({ user }) => {
    const rows = await db.all('SELECT * FROM orders WHERE buyer_id=? OR seller_id=? ORDER BY created_at DESC LIMIT 100', [user.id, user.id]);
    return { items: await Promise.all(rows.map((o) => orderView(o, user))) };
  });
  route('GET', '/api/orders/:id', true, async ({ user, params }) => orderView(await myOrder(user, params.id), user));

  route('POST', '/api/orders/:id/pay', true, async ({ user, params, body }) => {
    const o = await myOrder(user, params.id, 'buyer');
    if (!['pending_payment', 'payment_review'].includes(o.status)) throw new HttpError(400, 'لا يمكن الدفع في هذه الحالة');
    const ref = U.str(body.ref, 3, 60, 'رقم الحوالة');
    const photo = body.photo && new RegExp(`^/api/files/${user.id}_[\\w-]+\\.(jpg|png|webp)$`).test(body.photo) ? body.photo : null;
    await db.run("UPDATE orders SET status='payment_review', pay_ref=?, pay_photo=? WHERE id=?", [ref, photo, o.id]);
    return orderView(await db.get('SELECT * FROM orders WHERE id=?', [o.id]), user);
  });
  route('POST', '/api/orders/:id/ship', true, async ({ user, params, body }) => {
    const o = await myOrder(user, params.id, 'seller');
    if (o.status !== 'paid') throw new HttpError(400, 'لا يمكن الشحن قبل تأكيد الدفع من المنصة');
    await db.run("UPDATE orders SET status='shipped', carrier=?, waybill=?, eta=?, shipped_at=? WHERE id=?",
      [U.str(body.carrier, 2, 40, 'شركة الشحن'), U.str(body.waybill, 3, 60, 'رقم البوليصة'), U.str(body.eta, 3, 40, 'موعد الوصول'), now(), o.id]);
    const a = await db.get('SELECT title FROM auctions WHERE id=?', [o.auction_id]);
    await msg(o.buyer_id, 'تم شحن سلعتك', `«${a.title}» — شركة الشحن: ${body.carrier}، بوليصة: ${body.waybill}، الوصول: ${body.eta}`, `#/o/${o.id}`);
    return orderView(await db.get('SELECT * FROM orders WHERE id=?', [o.id]), user);
  });
  route('POST', '/api/orders/:id/receive', true, async ({ user, params, body }) => {
    const o = await myOrder(user, params.id, 'buyer');
    if (o.status !== 'shipped') throw new HttpError(400, 'لا يمكن تأكيد الاستلام الآن');
    if (!new RegExp(`^/(api/files|uploads/public)/${user.id}_[\\w-]+\\.(jpg|png|webp)$`).test(String(body.photo || ''))) throw new HttpError(400, 'صوّر السلعة بعد وصولها وأرفق الصورة');
    const note = body.note ? U.str(body.note, 0, 500, 'الملاحظة') : '';
    const s = await S();
    const release = addWorkingDays(now(), s.hold_days);
    await db.run("UPDATE orders SET status='received', received_at=?, receive_photo=?, receive_note=?, release_at=? WHERE id=?", [now(), body.photo, note, release, o.id]);
    const a = await db.get('SELECT title FROM auctions WHERE id=?', [o.auction_id]);
    await db.run("INSERT INTO tickets (id,user_id,kind,order_id,text,photo,created_at) VALUES (?,?,'receipt',?,?,?,?)", [uid(), user.id, o.id, `استلام «${a.title}». ${note}`.trim(), body.photo, now()]);
    await msg(o.seller_id, 'استلم المشتري السلعة', `«${a.title}»: سيُحوَّل مبلغك بعد ${fmtDate(release)} (${s.hold_days} أيام عمل).`, `#/o/${o.id}`);
    return orderView(await db.get('SELECT * FROM orders WHERE id=?', [o.id]), user);
  });
  route('GET', '/api/invoices/:id', true, async ({ user, params }) => {
    const inv = await db.get('SELECT * FROM invoices WHERE id=?', [params.id]);
    if (!inv || (inv.user_id !== user.id && !isStaff(user))) throw new HttpError(404, 'الفاتورة غير موجودة');
    const o = await db.get('SELECT * FROM orders WHERE id=?', [inv.order_id]);
    const a = await db.get('SELECT title FROM auctions WHERE id=?', [o.auction_id]);
    const u = await db.get('SELECT name,phone FROM users WHERE id=?', [inv.user_id]);
    const s = await S();
    return { ...inv, item: a.title, party: u, paid_at: o.paid_at, seller_info: { name: s.invoice_name || 'منصة Used', vat_no: s.invoice_vat_no, address: s.invoice_address } };
  });

  // ---------- تذاكر الدعم ----------
  route('POST', '/api/tickets', true, async ({ user, body }) => {
    const photo = body.photo && new RegExp(`^/api/files/${user.id}_[\\w-]+\\.(jpg|png|webp)$`).test(body.photo) ? body.photo : null;
    const order = body.order_id ? await db.get('SELECT id FROM orders WHERE id=? AND (buyer_id=? OR seller_id=?)', [String(body.order_id), user.id, user.id]) : null;
    await db.run("INSERT INTO tickets (id,user_id,kind,order_id,text,photo,created_at) VALUES (?,?,'support',?,?,?,?)", [uid(), user.id, order?.id || null, U.str(body.text, 3, 1000, 'الرسالة'), photo, now()]);
    return { ok: true };
  });
  route('GET', '/api/tickets', true, async ({ user }) => ({ items: await db.all("SELECT id,kind,text,status,reply,created_at FROM tickets WHERE user_id=? AND kind<>'receipt' ORDER BY created_at DESC LIMIT 50", [user.id]) }));

  // ================= المشرف المالي =================
  route('GET', '/api/finance/topups', ['finance'], async ({ query }) => ({
    items: await db.all('SELECT t.*, u.name, u.phone FROM topups t JOIN users u ON u.id=t.user_id WHERE t.status=? ORDER BY t.created_at ASC LIMIT 100', [query.status || 'pending']),
  }));
  route('POST', '/api/finance/topups/:id/decide', ['finance'], async ({ user, params, body }) => {
    const t = await db.get('SELECT * FROM topups WHERE id=?', [params.id]);
    if (!t || t.status !== 'pending') throw new HttpError(400, 'الطلب غير متاح');
    if (body.approve) {
      await db.tx(async (x) => {
        await x.run("UPDATE topups SET status='approved', decided_by=? WHERE id=?", [user.id, t.id]);
        await x.run('UPDATE users SET wallet=wallet+? WHERE id=?', [t.amount, t.user_id]);
        await x.run("INSERT INTO wallet_tx (id,user_id,amount,kind,ref,created_at) VALUES (?,?,?,'topup',?,?)", [uid(), t.user_id, t.amount, t.ref, now()]);
      });
      await msg(t.user_id, 'تم شحن رصيدك', `أضيف ${t.amount} ر.س إلى محفظتك.`, '#/wallet');
    } else {
      const reason = U.str(body.reason, 3, 200, 'سبب الرفض');
      await db.run("UPDATE topups SET status='rejected', decided_by=?, reject_reason=? WHERE id=?", [user.id, reason, t.id]);
      await msg(t.user_id, 'تعذّر شحن رصيدك', `رُفض طلب الشحن (${t.amount} ر.س): ${reason}`, '#/wallet');
    }
    return { ok: true };
  });

  // قرار المنصة في العربون المصادَر: تحويله للبائع تعويضاً أو الاحتفاظ به
  route('POST', '/api/finance/orders/:id/forfeit', ['finance'], async ({ user, params, body }) => {
    const to = body.to === 'seller' ? 'seller' : body.to === 'platform' ? 'platform' : null;
    if (!to) throw new HttpError(400, 'اختر الجهة');
    const out = await db.tx(async (t) => {
      const o = await t.get('SELECT * FROM orders WHERE id=?', [params.id]);
      if (!o || o.status !== 'defaulted' || !(o.credit > 0)) throw new HttpError(400, 'لا يوجد عربون مصادَر في هذا الطلب');
      const r = await t.run('UPDATE orders SET forfeit_to=? WHERE id=? AND forfeit_to IS NULL', [to, o.id]);
      if (!r.changes) throw new HttpError(400, 'سبق اتخاذ القرار');
      if (to === 'seller') {
        await t.run('UPDATE users SET wallet=wallet+? WHERE id=?', [o.credit, o.seller_id]);
        await t.run("INSERT INTO wallet_tx (id,user_id,amount,kind,auction_id,ref,created_at) VALUES (?,?,?,'forfeit_comp',?,?,?)", [uid(), o.seller_id, o.credit, o.auction_id, 'تعويض عن عدم دفع المشتري', now()]);
      }
      return o;
    });
    console.log(`[forfeit] ${user.id} order ${out.id} → ${to} ${out.credit}`);
    if (to === 'seller') await msg(out.seller_id, 'تعويض في محفظتك', `أضافت المنصة ${out.credit} ر.س إلى محفظتك من عربون المشتري الذي لم يدفع.`, '#/wallet');
    return { ok: true, to };
  });
  route('GET', '/api/finance/orders', ['finance'], async ({ user, query }) => {
    const st = String(query.status || 'payment_review');
    const rows = await db.all('SELECT * FROM orders WHERE status=? ORDER BY created_at ASC LIMIT 100', [st]);
    const items = [];
    for (const o of rows) { const v = await orderView(o, user); v.seller_iban = (await db.get('SELECT iban FROM users WHERE id=?', [o.seller_id]))?.iban || ''; v.can_release = o.status === 'received' && o.release_at <= now(); items.push(v); }
    return { items };
  });
  route('POST', '/api/finance/orders/:id/payment', ['finance'], async ({ user, params, body }) => {
    const o = await db.get('SELECT * FROM orders WHERE id=?', [params.id]);
    if (!o || o.status !== 'payment_review') throw new HttpError(400, 'الطلب ليس قيد مراجعة الدفع');
    const a = await db.get('SELECT title FROM auctions WHERE id=?', [o.auction_id]);
    if (!body.approve) {
      const reason = U.str(body.reason, 3, 200, 'سبب الرفض');
      await db.run("UPDATE orders SET status='pending_payment' WHERE id=?", [o.id]);
      await msg(o.buyer_id, 'لم يُؤكَّد دفعك', `«${a.title}»: ${reason}. أعد إرسال بيانات الحوالة.`, `#/o/${o.id}`);
      return { ok: true };
    }
    const s = await S();
    const vat = s.vat_on ? Math.round((o.commission * s.vat_pct) / (100 + s.vat_pct)) : 0; // العمولة شاملة الضريبة
    await db.tx(async (t) => {
      const r = await t.run("UPDATE orders SET status='paid', paid_at=? WHERE id=? AND status='payment_review'", [now(), o.id]);
      if (!r.changes) throw new HttpError(409, 'تمت معالجة الطلب');
      await t.run('INSERT INTO invoices (id,no,order_id,kind,user_id,amount,commission,vat,net,title,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [uid(), await nextInvoiceNo(), o.id, 'buy', o.buyer_id, o.price + (o.ship_fee || 0), 0, 0, o.price + (o.ship_fee || 0), `شراء: ${a.title}${o.ship_fee ? ` (شامل شحن ${o.ship_fee} ر.س)` : ''}${o.credit ? ` (منه عربون مخصوم ${o.credit} ر.س)` : ''}`, now()]);
      await t.run('INSERT INTO invoices (id,no,order_id,kind,user_id,amount,commission,vat,net,title,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [uid(), await nextInvoiceNo(), o.id, 'sell', o.seller_id, o.price, o.commission, vat, o.payout, `بيع: ${a.title}`, now()]);
    });
    await msg(o.buyer_id, 'تم تأكيد دفعك', `«${a.title}»: صدرت فاتورة الشراء. بانتظار شحن البائع.`, `#/o/${o.id}`);
    await msg(o.seller_id, 'المبلغ لدى المنصة، اشحن السلعة', `«${a.title}»: أدخل شركة الشحن والبوليصة وموعد الوصول. صدرت فاتورة البيع.`, `#/o/${o.id}`);
    return { ok: true };
  });
  route('POST', '/api/finance/orders/:id/release', ['finance'], async ({ user, params, body }) => {
    const o = await db.get('SELECT * FROM orders WHERE id=?', [params.id]);
    if (!o || o.status !== 'received') throw new HttpError(400, 'الطلب ليس بانتظار التحويل');
    if (o.release_at > now() && !(user.role === 'admin' && body.force)) throw new HttpError(400, `لا يُحوَّل المبلغ قبل ${fmtDate(o.release_at)}`);
    const ref = U.str(body.ref, 3, 60, 'رقم التحويل');
    await db.run("UPDATE orders SET status='released', payout_ref=?, released_at=? WHERE id=?", [ref, now(), o.id]);
    const a = await db.get('SELECT title FROM auctions WHERE id=?', [o.auction_id]);
    await msg(o.seller_id, 'تم تحويل مبلغك', `«${a.title}»: حُوّل ${o.payout} ر.س إلى حسابك (مرجع ${ref}).`, `#/o/${o.id}`);
    return { ok: true };
  });

  function periodRange(period) {
    const t = new Date(Date.now() + RIYADH);
    const y = t.getUTCFullYear(), m = t.getUTCMonth(), d = t.getUTCDate();
    let start;
    if (period === 'day') start = Date.UTC(y, m, d);
    else if (period === 'week') start = Date.UTC(y, m, d) - t.getUTCDay() * 86400e3;
    else if (period === 'month') start = Date.UTC(y, m, 1);
    else if (period === 'quarter') start = Date.UTC(y, Math.floor(m / 3) * 3, 1);
    else throw new HttpError(400, 'الفترة غير صحيحة');
    return { from: start - RIYADH, to: now() };
  }
  route('GET', '/api/finance/report', ['finance'], async ({ query }) => {
    const { from, to } = periodRange(query.period || 'day');
    const s = await S();
    const sumTx = async (kind) => -((await db.get('SELECT COALESCE(SUM(amount),0) AS v FROM wallet_tx WHERE kind=? AND created_at>=? AND created_at<=?', [kind, from, to])).v);
    const entry_fees = await sumTx('entry_fee'), packages = await sumTx('package');
    const rows = await db.all("SELECT o.id,o.price,o.commission,o.payout,o.status,o.paid_at,a.title FROM orders o JOIN auctions a ON a.id=o.auction_id WHERE o.paid_at>=? AND o.paid_at<=? AND o.status IN ('paid','shipped','received','released') ORDER BY o.paid_at", [from, to]);
    const sales = rows.reduce((x, r) => x + r.price, 0), commission = rows.reduce((x, r) => x + r.commission, 0);
    const platform = entry_fees + packages + commission;
    const held = (await db.get("SELECT COALESCE(SUM(payout),0) AS v FROM orders WHERE status IN ('paid','shipped','received')")).v;
    const released = (await db.get('SELECT COALESCE(SUM(payout),0) AS v FROM orders WHERE released_at>=? AND released_at<=?', [from, to])).v;
    return {
      period: query.period || 'day', from, to, vat_pct: s.vat_on ? s.vat_pct : 0, vat_on: !!s.vat_on, commission_on: !!s.commission_on, orders_count: rows.length, sales_total: sales, entry_fees, packages, commission,
      platform_revenue: platform, vat_on_revenue: s.vat_on ? Math.round((platform * s.vat_pct) / (100 + s.vat_pct)) : 0, held_funds: held, released_in_period: released, rows,
    };
  });

  // ================= الدعم والمشرف العام =================
  // ---- إدارة عقود العملاء (محفوظة في حساب كل عميل) ----
  const cEvent = (t, id, by, action, detail) => t.run('INSERT INTO contract_events (id,contract_id,action,detail,by_user,created_at) VALUES (?,?,?,?,?,?)', [uid(), id, action, detail || '', by, now()]);
  route('GET', '/api/staff/contracts', ['support'], async ({ query }) => {
    const q = String(query.q || '').trim(), st = ['active', 'suspended', 'deleted'].includes(query.status) ? query.status : null;
    const like = `%${q}%`;
    const rows = await db.all(`SELECT c.id,c.no,c.kind,c.name,c.id_number,c.phone,c.status,c.signed_at,c.user_id FROM contracts c WHERE (?='' OR c.name LIKE ? OR c.phone LIKE ? OR c.id_number LIKE ? OR c.no LIKE ?)${st ? ' AND c.status=?' : ''} ORDER BY c.signed_at DESC LIMIT 100`, st ? [q, like, like, like, like, st] : [q, like, like, like, like]);
    return { items: rows };
  });
  const getContract = async (id) => { const c = await db.get('SELECT * FROM contracts WHERE id=?', [id]); if (!c) throw new HttpError(404, 'العقد غير موجود'); return c; };
  route('POST', '/api/staff/contracts/:id/status', ['support'], async ({ user, params, body }) => {
    const c = await getContract(params.id); const to = body.status === 'suspended' ? 'suspended' : body.status === 'active' ? 'active' : null;
    if (!to) throw new HttpError(400, 'حالة غير صحيحة'); if (c.status === 'deleted') throw new HttpError(400, 'العقد محذوف');
    const reason = U.str(body.reason || (to === 'active' ? 'تفعيل' : ''), 2, 200, 'السبب');
    await db.tx(async (t) => { await t.run('UPDATE contracts SET status=? WHERE id=?', [to, c.id]); await cEvent(t, c.id, user.id, to === 'active' ? 'activate' : 'suspend', reason); });
    await msg(c.user_id, to === 'suspended' ? 'أُوقف عقدك' : 'فُعّل عقدك', to === 'suspended' ? `أوقفت الإدارة عقدك (${c.no}) وتعذّر عليك المزايدة والبيع مؤقتاً. السبب: ${reason}` : `أُعيد تفعيل عقدك (${c.no}).`, '#/profile');
    return { ok: true, status: to };
  });
  // تعديل بيانات الطرف الثاني (الاسم/الهوية) يُسجَّل كملحق بسبب ومنفّذ، ويبقى النص الموقّع كما هو للإثبات
  route('POST', '/api/staff/contracts/:id/edit', ['admin'], async ({ user, params, body }) => {
    const c = await getContract(params.id); if (c.status === 'deleted') throw new HttpError(400, 'العقد محذوف');
    const name = body.name ? U.str(body.name, 2, 60, 'الاسم') : c.name; const idn = body.id_number ? idOf(body.id_number) : c.id_number;
    const reason = U.str(body.reason, 3, 200, 'سبب التعديل');
    if (name === c.name && idn === c.id_number) throw new HttpError(400, 'لا تغيير');
    await db.tx(async (t) => {
      await t.run('UPDATE contracts SET name=?, id_number=? WHERE id=?', [name, idn, c.id]);
      await t.run('UPDATE verifications SET id_number=? WHERE contract_id=?', [idn, c.id]);
      if (name !== c.name) await t.run('UPDATE users SET name=? WHERE id=?', [name, c.user_id]);
      await cEvent(t, c.id, user.id, 'edit', `الاسم: ${c.name} ← ${name} | الهوية: ${c.id_number} ← ${idn} | السبب: ${reason}`);
    });
    return { ok: true };
  });
  // الحذف إلغاء منطقي: يختفي عن العميل ويُعاد توثيقه، وتبقى النسخة والسجل عند الإدارة
  route('POST', '/api/staff/contracts/:id/delete', ['admin'], async ({ user, params, body }) => {
    const c = await getContract(params.id); if (c.status === 'deleted') throw new HttpError(400, 'العقد محذوف مسبقاً');
    const reason = U.str(body.reason, 3, 200, 'سبب الحذف');
    await db.tx(async (t) => {
      await t.run("UPDATE contracts SET status='deleted' WHERE id=?", [c.id]);
      await t.run("UPDATE verifications SET status='rejected', reject_reason='أُلغي العقد، وقّع عقداً جديداً' WHERE contract_id=?", [c.id]);
      await cEvent(t, c.id, user.id, 'delete', reason);
    });
    await msg(c.user_id, 'أُلغي عقدك', `ألغت الإدارة عقدك (${c.no}). وقّع عقداً جديداً من «حسابي» لمتابعة الاستخدام.`, '#/profile');
    return { ok: true };
  });
  route('GET', '/api/staff/verifications', ['support'], async ({ query }) => ({
    items: await db.all('SELECT v.*, u.name, u.phone, c.signed_at AS contract_signed_at FROM verifications v JOIN users u ON u.id=v.user_id LEFT JOIN contracts c ON c.id=v.contract_id WHERE v.status=? ORDER BY v.created_at ASC LIMIT 100', [query.status || 'pending']),
  }));
  route('POST', '/api/staff/verifications/:id/decide', ['support'], async ({ user, params, body }) => {
    const v = await db.get('SELECT * FROM verifications WHERE id=?', [params.id]);
    if (!v || v.status !== 'pending') throw new HttpError(400, 'الطلب غير متاح');
    const label = v.kind === 'seller' ? 'البائع' : 'المزايد';
    if (body.approve) {
      await db.run("UPDATE verifications SET status='approved', decided_by=? WHERE id=?", [user.id, v.id]);
      await msg(v.user_id, `تم توثيق حسابك (${label})`, v.kind === 'seller' ? 'يمكنك الآن عرض سلعك في المزادات.' : 'يمكنك الآن الدخول للمزادات والمزايدة.', '#/');
    } else {
      const reason = U.str(body.reason, 3, 200, 'سبب الرفض');
      await db.run("UPDATE verifications SET status='rejected', reject_reason=?, decided_by=? WHERE id=?", [reason, user.id, v.id]);
      await msg(v.user_id, `رُفض توثيق حسابك (${label})`, reason, '#/profile');
    }
    return { ok: true };
  });
  route('GET', '/api/staff/tickets', ['support', 'finance'], async ({ user, query }) => {
    const kinds = user.role === 'finance' ? ['receipt', 'support'] : user.role === 'support' ? ['support', 'report'] : ['support', 'report', 'receipt'];
    const kind = query.kind && kinds.includes(query.kind) ? [query.kind] : kinds;
    return { items: await db.all(`SELECT t.*, u.name, u.phone, a.seller_id, a.title AS auction_title FROM tickets t JOIN users u ON u.id=t.user_id LEFT JOIN auctions a ON a.id=t.auction_id WHERE t.status=? AND t.kind IN (${kind.map(() => '?').join(',')}) ORDER BY t.created_at ASC LIMIT 100`, [query.status || 'open', ...kind]) };
  });
  route('POST', '/api/staff/tickets/:id/reply', ['support', 'finance'], async ({ user, params, body }) => {
    const t = await db.get('SELECT * FROM tickets WHERE id=?', [params.id]);
    if (!t) throw new HttpError(404, 'غير موجود');
    const reply = body.reply ? U.str(body.reply, 1, 1000, 'الرد') : '';
    await db.run('UPDATE tickets SET reply=?, replied_by=?, status=? WHERE id=?', [reply || t.reply, user.id, body.close === false ? 'open' : 'closed', t.id]);
    if (reply) await msg(t.user_id, 'ردّ من الدعم', reply, '#/support');
    return { ok: true };
  });

  async function banUser(actor, userId, reason, banIp) {
    const u = await db.get('SELECT * FROM users WHERE id=?', [userId]);
    if (!u) throw new HttpError(404, 'المستخدم غير موجود');
    if (isStaff(u)) throw new HttpError(400, 'لا يمكن حظر حساب إداري');
    await db.run('UPDATE users SET active=0, ban_reason=? WHERE id=?', [reason, u.id]);
    const openIds = await db.all("SELECT id FROM auctions WHERE seller_id=? AND status='open'", [u.id]);
    await db.run("UPDATE auctions SET status='removed' WHERE seller_id=? AND status='open'", [u.id]);
    for (const x of openIds) await refundAuction(x.id);
    let n = 0;
    if (banIp) {
      for (const d of await db.all('SELECT ip,device FROM user_devices WHERE user_id=?', [u.id])) {
        for (const [kind, value] of [['ip', d.ip], ['device', d.device]]) {
          if (!value || (kind === 'ip' && ['::1', '127.0.0.1'].includes(value))) continue;
          if (await db.get('SELECT 1 AS x FROM bans WHERE kind=? AND value=?', [kind, value])) continue;
          await db.run('INSERT INTO bans (id,kind,value,reason,user_id,created_at) VALUES (?,?,?,?,?,?)', [uid(), kind, value, reason, u.id, now()]); n++;
        }
      }
    }
    return { banned: true, blocks: n };
  }
  route('POST', '/api/admin/users/:id/ban', ['support'], async ({ user, params, body }) => banUser(user, params.id, U.str(body.reason, 3, 200, 'سبب الحظر'), body.ban_ip !== false));
  route('POST', '/api/admin/users/:id/unban', true, async ({ user, params }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    await db.run('UPDATE users SET active=1, ban_reason=NULL, violations=0 WHERE id=?', [params.id]);
    await db.run('DELETE FROM bans WHERE user_id=?', [params.id]);
    return { ok: true };
  });
  route('GET', '/api/admin/users', ['support'], async ({ query }) => {
    const q = String(query.q || '').trim().slice(0, 30);
    return { items: await db.all(`SELECT id,phone,name,role,active,ban_reason,wallet,violations,zone_id,created_at FROM users ${q ? 'WHERE phone LIKE ? OR name LIKE ?' : ''} ORDER BY created_at DESC LIMIT 60`, q ? [`%${q}%`, `%${q}%`] : []) };
  });
  route('GET', '/api/admin/bans', true, async ({ user }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    return { items: await db.all('SELECT * FROM bans ORDER BY created_at DESC LIMIT 100') };
  });
  // إدارة الإعلانات (مزادات وعروض): بحث وإيقاف وإعادة تفعيل
  route('GET', '/api/staff/auctions', ['support'], async ({ query }) => {
    const q = String(query.q || '').trim().slice(0, 40), st = String(query.status || '').trim();
    const w = [], p = [];
    if (q) { w.push('(a.title LIKE ? OR u.name LIKE ? OR u.phone LIKE ?)'); p.push(`%${q}%`, `%${q}%`, `%${q.replace(/^0/, '')}%`); }
    if (['open', 'sold', 'removed', 'cancelled', 'no_sale'].includes(st)) { w.push('a.status=?'); p.push(st); }
    const rows = await db.all(`SELECT a.id,a.seller_id,a.title,a.kind,a.status,a.current_price,a.final_price,a.qty,a.qty_left,a.end_at,a.bids_count,a.created_at,z.name AS zone_name,u.name AS seller_name,u.phone AS seller_phone FROM auctions a JOIN zones z ON z.id=a.zone_id JOIN users u ON u.id=a.seller_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY a.created_at DESC LIMIT 100`, p);
    return { items: rows.map((r) => ({ ...r, is_open: r.status === 'open' && (r.kind === 'fixed' || r.end_at > now()) })) };
  });
  route('POST', '/api/staff/auctions/:id/restore', ['support'], async ({ params }) => {
    const a = await db.get('SELECT * FROM auctions WHERE id=?', [params.id]);
    if (!a || a.status !== 'removed') throw new HttpError(400, 'الإعلان غير موقوف');
    if (a.kind === 'auction' && (a.end_at <= now() || a.bids_count > 0)) throw new HttpError(400, 'لا يمكن إعادة مزاد انتهى وقته أو عليه مزايدات');
    if (a.kind === 'fixed' && (a.qty_left ?? 1) <= 0) throw new HttpError(400, 'نفدت كمية هذا العرض');
    await db.run("UPDATE auctions SET status='open' WHERE id=?", [a.id]);
    await msg(a.seller_id, 'أُعيد تفعيل إعلانك', `«${a.title}» عاد منشوراً.`, `#/a/${a.id}`);
    return { ok: true };
  });
  route('POST', '/api/admin/auctions/:id/remove', ['support'], async ({ params, body }) => {
    const a = await db.get('SELECT * FROM auctions WHERE id=?', [params.id]);
    if (!a || a.status !== 'open') throw new HttpError(400, 'المزاد غير مفتوح');
    const reason = U.str(body.reason, 3, 200, 'السبب');
    await db.run("UPDATE auctions SET status='removed' WHERE id=?", [a.id]);
    await refundAuction(a.id);
    await msg(a.seller_id, 'أُزيل مزادك', `«${a.title}»: ${reason}`, '#/my');
    return { ok: true };
  });
  route('GET', '/api/admin/settings', true, async ({ user }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    return { settings: await S(), limits: Object.fromEntries(Object.entries(DEFAULTS).map(([k, [, a, b]]) => [k, [a, b]])), zones: await db.all('SELECT * FROM zones ORDER BY name') };
  });
  route('POST', '/api/admin/settings', true, async ({ user, body }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    const cur = await S(), next = { ...cur };
    for (const [k, [, min, max]] of Object.entries(DEFAULTS)) if (body[k] !== undefined) next[k] = U.num(body[k], min, max, k);
    if (next.min_minutes > next.max_minutes) throw new HttpError(400, 'الحد الأدنى لمدة المزاد أكبر من الأعلى');
    next.default_minutes = Math.min(Math.max(next.default_minutes, next.min_minutes), next.max_minutes);
    for (const k of Object.keys(DEFAULTS)) await setSetting(k, next[k]);
    for (const k of TEXT_SETTINGS) if (body[k] !== undefined) await setSetting(k, U.str(String(body[k]), 0, 500, k));
    return { settings: await S() };
  });
  // تفعيل مدن المملكة: يضيف الناقص ويفعّل الموقوف (ولا يغيّر نطاق المدن الموجودة)
  // حالة مزوّد الرسائل (OTP) والرصيد. المفتاح لا يُعرض ولا يُحفظ هنا، مكانه أسرار الخادم فقط.
  route('GET', '/api/admin/sms', true, async ({ user }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    const prov = cfg.smsProvider || 'console', au = prov === 'authentica';
    const out = { provider: prov, name: au ? 'Authentica (أوثنتيكا)' : prov === 'http' ? 'مزوّد عبر رابط (http)' : 'لا يوجد مزوّد (وضع تجريبي)', site: au ? 'https://authentica.sa' : '', dashboard: au ? 'https://portal.authentica.sa' : '', api: au ? 'https://api.authentica.sa' : '', key_set: au ? !!cfg.authenticaKey : null, template: au ? (cfg.authenticaTemplate || '') : '', balance: null, error: null, alert_below: Number((await db.get("SELECT value FROM settings WHERE key='sms_alert_below'"))?.value ?? 100) };
    if (au && cfg.authenticaKey) {
      try {
        const r = await fetch('https://api.authentica.sa/api/v2/balance', { headers: { accept: 'application/json', 'X-Authorization': cfg.authenticaKey }, signal: AbortSignal.timeout(10000) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) out.error = `رفض المزوّد الطلب (HTTP ${r.status})`;
        else { const b = j?.data?.balance ?? j?.balance; if (b === undefined || b === null) out.error = 'وصل رد من المزوّد لكن بدون رقم رصيد'; else out.balance = Number(b); }
      } catch (e) { out.error = 'تعذر الاتصال بالمزوّد'; }
    }
    out.low = out.balance !== null && out.alert_below > 0 && out.balance < out.alert_below;
    return out;
  });
  route('GET', '/api/admin/moderation', true, async ({ user }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    return { key_set: !!cfg.moderationKey, on: !!(await S()).image_check, provider: 'Anthropic Claude', model: cfg.moderationModel || 'claude-haiku-5-5' };
  });
  route('POST', '/api/admin/sms', true, async ({ user, body }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    const v = U.int(body.alert_below, 0, 100000, 'حد التنبيه (0 = بلا تنبيه)');
    await setSetting('sms_alert_below', v);
    return { alert_below: v };
  });
  route('POST', '/api/admin/zones/saudi', true, async ({ user }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    let added = 0, activated = 0;
    for (const [name, lat, lng, r] of SAUDI_CITIES) {
      const ex = await db.get('SELECT id,active FROM zones WHERE name=?', [name]);
      if (!ex) { await db.run('INSERT INTO zones (id,name,lat,lng,radius_km,active) VALUES (?,?,?,?,?,1)', ['z' + uid().slice(0, 8), name, lat, lng, r]); added++; }
      else if (!ex.active) { await db.run('UPDATE zones SET active=1 WHERE id=?', [ex.id]); activated++; }
    }
    return { ok: true, added, activated, total: (await db.get('SELECT COUNT(*) AS n FROM zones WHERE active=1')).n };
  });
  route('POST', '/api/admin/zones', true, async ({ user, body }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    const name = U.str(body.name, 2, 40, 'اسم المدينة/النطاق');
    const lat = Number(body.lat), lng = Number(body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new HttpError(400, 'إحداثيات الموقع غير صحيحة');
    if (await db.get('SELECT 1 AS x FROM zones WHERE name=?', [name])) throw new HttpError(400, 'يوجد نطاق بهذا الاسم');
    const id = 'z' + uid().slice(0, 8);
    await db.run('INSERT INTO zones (id,name,lat,lng,radius_km,active) VALUES (?,?,?,?,?,1)', [id, name, lat, lng, U.int(body.radius_km ?? 30, 1, 500, 'النطاق (كم)')]);
    return { ok: true, id };
  });
  route('POST', '/api/admin/zones/:id', true, async ({ user, params, body }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    const z = await db.get('SELECT * FROM zones WHERE id=?', [params.id]);
    if (!z) throw new HttpError(404, 'غير موجود');
    await db.run('UPDATE zones SET radius_km=?, active=? WHERE id=?', [body.radius_km !== undefined ? U.int(body.radius_km, 1, 500, 'النطاق (كم)') : z.radius_km, body.active === undefined ? z.active : body.active ? 1 : 0, z.id]);
    return { ok: true };
  });
  route('GET', '/api/admin/staff', true, async ({ user }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    return { items: await db.all("SELECT id,phone,name,role FROM users WHERE role<>'user' ORDER BY created_at") };
  });
  route('POST', '/api/admin/staff', true, async ({ user, body }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    const phone = U.normPhone(body.phone);
    if (!phone) throw new HttpError(400, 'رقم الجوال غير صحيح');
    if (!['finance', 'support', 'admin'].includes(body.role)) throw new HttpError(400, 'الدور غير صحيح');
    const u = await db.get('SELECT * FROM users WHERE phone=?', [phone]);
    if (u) await db.run('UPDATE users SET role=? WHERE id=?', [body.role, u.id]);
    else await db.run('INSERT INTO users (id,phone,name,role,created_at) VALUES (?,?,?,?,?)', [uid(), phone, U.str(body.name, 2, 60, 'الاسم'), body.role, now()]);
    return { ok: true };
  });
  route('POST', '/api/admin/staff/:id/remove', true, async ({ user, params }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    if (params.id === user.id) throw new HttpError(400, 'لا يمكنك إزالة نفسك');
    await db.run("UPDATE users SET role='user' WHERE id=?", [params.id]);
    return { ok: true };
  });
  route('GET', '/api/admin/overview', true, async ({ user }) => {
    if (!isStaff(user)) throw new HttpError(403, 'غير مسموح');
    const n = async (sql, p = []) => (await db.get(sql, p)).n;
    return {
      open_auctions: await n("SELECT COUNT(*) AS n FROM auctions WHERE status='open'"), users: await n('SELECT COUNT(*) AS n FROM users'),
      pending_verifications: await n("SELECT COUNT(*) AS n FROM verifications WHERE status='pending'"), pending_topups: await n("SELECT COUNT(*) AS n FROM topups WHERE status='pending'"),
      payments_review: await n("SELECT COUNT(*) AS n FROM orders WHERE status='payment_review'"), to_release: await n("SELECT COUNT(*) AS n FROM orders WHERE status='received'"),
      open_tickets: await n("SELECT COUNT(*) AS n FROM tickets WHERE status='open'"),
    };
  });

  // ================= البوتات التجريبية (تزايد على المزادات لتجربة المنصة) =================
  const botsOn = async () => (await db.get("SELECT value FROM settings WHERE key='bots_enabled'"))?.value === '1';
  const h32 = (str) => { let h = 2166136261; for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const BOT_NAMES = ['أبو سعود', 'سالم', 'منصور', 'ريم', 'بندر', 'فهد', 'نورة', 'خالد', 'لينا', 'عبدالله', 'سلطان', 'هند'];
  async function ensureBots(zoneId) {
    const n = (await S()).bots_count;
    const ex = await db.all('SELECT id FROM users WHERE is_bot=1 AND zone_id=?', [zoneId]);
    let have = ex.length;
    for (let k = ex.length; have < n && k < n * 4; k++) {
      const id = uid(), phone = `+96659${String(h32(zoneId + k)).slice(0, 8).padStart(8, '0')}`;
      if (await db.get('SELECT 1 AS x FROM users WHERE phone=?', [phone])) continue;
      await db.run("INSERT INTO users (id,phone,name,role,zone_id,is_bot,created_at) VALUES (?,?,?,'user',?,1,?)", [id, phone, `${BOT_NAMES[(h32(zoneId) + k) % BOT_NAMES.length]} (تجريبي)`, zoneId, now()]);
      await db.run("INSERT INTO verifications (id,user_id,kind,id_number,id_photo,status,created_at) VALUES (?,?,'bidder','1000000000','bot','approved',?)", [uid(), id, now()]);
      have++;
    }
    return db.all('SELECT id FROM users WHERE is_bot=1 AND zone_id=? ORDER BY created_at, id LIMIT ?', [zoneId, n]);
  }
  async function botTick() {
    if (!(await botsOn())) return;
    const s = await S(), fast = !!cfg.botFast;
    const open = await db.all("SELECT * FROM auctions WHERE status='open' AND kind='auction' AND end_at>?", [now() + (fast ? 0 : 8000)]);
    for (const a of open) {
      const seller = await db.get('SELECT is_bot FROM users WHERE id=?', [a.seller_id]);
      if (seller?.is_bot) continue;
      const bots = await ensureBots(a.zone_id);
      const elapsed = now() - a.start_at;
      for (const bot of bots) {
        if (!fast && (elapsed < 3000 + (h32(bot.id + a.id) % 12000))) continue;
        if (!fast && Math.random() > 0.35) continue;
        let en = await db.get('SELECT * FROM entries WHERE auction_id=? AND user_id=?', [a.id, bot.id]);
        if (!en) { await db.run("INSERT INTO entries (id,auction_id,user_id,fee,via,created_at) VALUES (?,?,?,0,'bot',?)", [uid(), a.id, bot.id, now()]); en = { bids_used: 0 }; }
        try {
          await db.tx(async (t) => {
            const cur = await t.get('SELECT * FROM auctions WHERE id=?', [a.id]);
            const e2 = await t.get('SELECT * FROM entries WHERE auction_id=? AND user_id=?', [a.id, bot.id]);
            if (cur.status !== 'open' || cur.end_at <= now() || cur.top_bidder_id === bot.id) return;
            const amount = (cur.bids_count ? cur.current_price + cur.min_increment : cur.start_price) + (fast ? 0 : Math.floor(Math.random() * 3) * cur.min_increment);
            await t.run('UPDATE entries SET bids_used=bids_used+1 WHERE id=?', [e2.id]);
            await t.run('INSERT INTO bids (id,auction_id,user_id,amount,created_at) VALUES (?,?,?,?,?)', [uid(), cur.id, bot.id, amount, now()]);
            await t.run('UPDATE auctions SET current_price=?, bids_count=bids_count+1, top_bidder_id=? WHERE id=?', [amount, bot.id, cur.id]);
            if (cur.top_bidder_id) ping(cur.top_bidder_id, 'تم تجاوز مزايدتك', `«${cur.title}» وصل ${amount} ر.س`, `#/a/${cur.id}`);
            ping(cur.seller_id, 'مزايدة جديدة على مزادك', `«${cur.title}» وصل ${amount} ر.س`, `#/a/${cur.id}`);
          });
        } catch (e) { if (!(e instanceof HttpError)) throw e; }
        if (!fast) break; // مزايدة واحدة لكل دورة ليبدو التنافس طبيعياً
      }
    }
    // المشتري البوت يدفع ثم يستلم تلقائياً، ليجرّب البائع والمشرف المالي بقية المراحل
    for (const o of await db.all("SELECT o.* FROM orders o JOIN users u ON u.id=o.buyer_id WHERE u.is_bot=1 AND o.status IN ('pending_payment','shipped')")) {
      if (!fast && now() - o.created_at < 5000) continue;
      if (o.status === 'pending_payment') await db.run("UPDATE orders SET status='payment_review', pay_ref=? WHERE id=? AND status='pending_payment'", ['BOT-' + o.id.slice(0, 6), o.id]);
      else if (!fast && now() - (o.shipped_at || now()) < 5000) continue;
      else await db.run("UPDATE orders SET status='received', received_at=?, receive_photo='/uploads/public/bot.jpg', release_at=? WHERE id=? AND status='shipped'", [now(), addWorkingDays(now(), s.hold_days), o.id]);
    }
  }
  async function deleteBots() {
    const B = '(SELECT id FROM users WHERE is_bot=1)';
    await db.tx(async (t) => {
      await t.run(`UPDATE orders SET status='cancelled' WHERE buyer_id IN ${B} AND status NOT IN ('released','cancelled')`);
      const affected = await t.all(`SELECT DISTINCT auction_id FROM bids WHERE user_id IN ${B}`);
      await t.run(`DELETE FROM bids WHERE user_id IN ${B}`);
      await t.run(`DELETE FROM entries WHERE user_id IN ${B}`);
      for (const { auction_id } of affected) {
        const a = await t.get('SELECT * FROM auctions WHERE id=?', [auction_id]);
        if (!a || a.status !== 'open') continue;
        const top = await t.get('SELECT user_id, amount FROM bids WHERE auction_id=? ORDER BY amount DESC, created_at ASC LIMIT 1', [auction_id]);
        const cnt = (await t.get('SELECT COUNT(*) AS n FROM bids WHERE auction_id=?', [auction_id])).n;
        await t.run('UPDATE auctions SET current_price=?, bids_count=?, top_bidder_id=? WHERE id=?', [top ? top.amount : a.start_price, cnt, top ? top.user_id : null, auction_id]);
      }
      await t.run(`DELETE FROM verifications WHERE user_id IN ${B}`);
      await t.run(`DELETE FROM user_devices WHERE user_id IN ${B}`);
      await t.run(`DELETE FROM messages WHERE user_id IN ${B}`);
      await t.run('DELETE FROM users WHERE is_bot=1');
    });
  }
  route('GET', '/api/admin/bots', true, async ({ user }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    return { enabled: await botsOn(), count: (await db.get('SELECT COUNT(*) AS n FROM users WHERE is_bot=1')).n, target: (await S()).bots_count };
  });
  route('POST', '/api/admin/bots', true, async ({ user, body }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    if (body.count !== undefined) await setSetting('bots_count', U.int(body.count, 1, 50, 'عدد البوتات'));
    if (body.enabled !== undefined) await setSetting('bots_enabled', body.enabled ? '1' : '0');
    return { enabled: await botsOn(), target: (await S()).bots_count };
  });
  route('POST', '/api/admin/bots/delete', true, async ({ user }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    await setSetting('bots_enabled', '0');
    await deleteBots();
    return { ok: true };
  });

  // ================= الخادم والملفات الثابتة =================
  const readBody = (req, limit) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'الطلب كبير')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!chunks.length) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch { reject(new HttpError(400, 'JSON غير صالح')); } });
    req.on('error', reject);
  });
  const send = (res, status, data) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(data)); };

  function serveStatic(req, res, pathname) {
    const secure = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'SAMEORIGIN', 'referrer-policy': 'same-origin' };
    let file;
    if (pathname.startsWith('/uploads/public/')) {
      const name = path.basename(pathname);
      db.get("SELECT data FROM files WHERE name=? AND kind='public'", [name]).then((row) => {
        if (!row || !/^[\w-]+\.(jpg|png|webp)$/.test(name)) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'content-type': MIME['.' + name.split('.').pop()], 'cache-control': 'public, max-age=86400', ...secure });
        res.end(Buffer.from(row.data, 'base64'));
      }).catch(() => { res.writeHead(500); res.end(); });
      return;
    }
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    file = path.normalize(path.join(cfg.webDir, rel));
    if (!file.startsWith(cfg.webDir + path.sep) && file !== cfg.webDir) { res.writeHead(403); return res.end(); }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      if (path.extname(pathname) && !pathname.endsWith('.html')) { res.writeHead(404); return res.end('Not found'); }
      const page = path.join(cfg.webDir, pathname.replace(/^\/+/, '') + '.html');
      file = fs.existsSync(page) && pathname !== '/' ? page : path.join(cfg.webDir, 'index.html');
    }
    const ext = path.extname(file);
    const noCache = ['.html', '.js', '.css', '.webmanifest'].includes(ext);
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': noCache ? 'no-cache' : 'public, max-age=3600', ...secure });
    res.end(fs.readFileSync(file));
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const ip = (cfg.trustProxy && req.headers['x-forwarded-for']?.split(',')[0].trim()) || req.socket.remoteAddress || '';
    try {
      if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, decodeURIComponent(url.pathname));
      if (!apiLimit(ip)) throw new HttpError(429, 'طلبات كثيرة');
      if (url.pathname === '/api/events' && req.method === 'GET') {
        const user = await authUser(url.searchParams.get('token'));
        if (!user) throw new HttpError(401, 'غير مصرّح');
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write('retry: 3000\n\n');
        if (!streams.has(user.id)) streams.set(user.id, new Set());
        streams.get(user.id).add(res);
        const ka = setInterval(() => res.write(': ping\n\n'), 25000);
        req.on('close', () => { clearInterval(ka); streams.get(user.id)?.delete(res); });
        return;
      }
      const m = routes.find((r) => r.method === req.method && r.rx.test(url.pathname));
      if (!m) throw new HttpError(404, 'المسار غير موجود');
      const params = {}, mm = url.pathname.match(m.rx);
      m.keys.forEach((k, i) => (params[k] = decodeURIComponent(mm[i + 1])));
      let user = null;
      if (m.auth) {
        const h = req.headers.authorization || '';
        user = await authUser(h.startsWith('Bearer ') ? h.slice(7) : '');
        if (!user) throw new HttpError(401, 'سجّل دخولك أولاً');
        if (Array.isArray(m.auth) && user.role !== 'admin' && !m.auth.includes(user.role)) throw new HttpError(403, 'غير مسموح لهذا الحساب');
      }
      const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req, url.pathname === '/api/uploads' ? 12e6 : 64e3);
      const out = await m.handler({ req, res, params, query: Object.fromEntries(url.searchParams), body, user, ip });
      if (out !== undefined) send(res, 200, out);
    } catch (e) {
      if (res.headersSent) return res.end();
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      console.error(e);
      send(res, 500, { error: 'خطأ في الخادم' });
    }
  });

  const timer = setInterval(() => closeExpired().catch((e) => console.error('closeExpired', e)), cfg.sweepMs);
  timer.unref();
  const botTimer = setInterval(() => botTick().catch((e) => console.error('botTick', e)), cfg.botMs || 2000);
  botTimer.unref();
  return {
    server, db, closeExpired, botTick, deleteBots,
    close: async () => { clearInterval(timer); clearInterval(botTimer); for (const s of streams.values()) for (const r of s) r.end(); await new Promise((r) => server.close(r)); await db.close(); },
  };
}
