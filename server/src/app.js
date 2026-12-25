import { generateVapid, sendPush as wpSend } from './webpush.js';
import http from 'node:http';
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
  entry_fee: [15, 0, 5000], package_fee: [30, 0, 50000], package_days: [30, 1, 365], max_bids: [3, 1, 100],
  min_minutes: [5, 1, 1440], max_minutes: [120, 1, 10080], default_minutes: [10, 1, 10080], min_increment: [5, 1, 100000],
  pay_hours: [24, 1, 720], hold_days: [7, 0, 60], commission_pct: [0, 0, 50], vat_pct: [15, 0, 30], violations_ban: [3, 1, 50],
};
const TEXT_SETTINGS = ['bank_info', 'invoice_name', 'invoice_vat_no', 'invoice_address'];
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
    const rows = await db.all('SELECT kind,status,reject_reason FROM verifications WHERE user_id=?', [userId]);
    const out = { seller: { status: 'none' }, bidder: { status: 'none' } };
    for (const r of rows) out[r.kind] = { status: r.status, reason: r.reject_reason };
    return out;
  }
  async function meView(u) {
    const zone = u.zone_id ? await db.get('SELECT id,name FROM zones WHERE id=?', [u.zone_id]) : null;
    return {
      id: u.id, phone: u.phone, name: u.name, role: u.role, avatar: u.avatar, wallet: u.wallet, iban: u.iban || '',
      package_until: u.package_until && u.package_until > now() ? u.package_until : null, zone, has_location: u.lat != null,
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
      entry_fee: s.entry_fee, package_fee: s.package_fee, package_days: s.package_days, max_bids: s.max_bids, min_minutes: s.min_minutes,
      max_minutes: s.max_minutes, default_minutes: s.default_minutes, min_increment: s.min_increment, pay_hours: s.pay_hours, hold_days: s.hold_days,
      bank_info: s.bank_info, categories: await db.all('SELECT id,name,icon FROM categories WHERE active=1 ORDER BY sort'),
      zones: await db.all('SELECT id,name,radius_km FROM zones WHERE active=1 ORDER BY name'),
    };
  });

  // --- الدخول ---
  route('POST', '/api/auth/otp', false, async ({ body, ip, req }) => {
    if (!otpIpLimit(ip)) throw new HttpError(429, 'محاولات كثيرة، حاول بعد قليل');
    await assertNotBanned(ip, req.headers['x-device']);
    const phone = U.normPhone(body.phone);
    if (!phone) throw new HttpError(400, 'رقم الجوال غير صحيح');
    const recent = await db.get('SELECT COUNT(*) AS n FROM otps WHERE phone=? AND created_at>?', [phone, now() - 10 * 60e3]);
    if (recent.n >= 3) throw new HttpError(429, 'تم إرسال عدة رموز، انتظر 10 دقائق');
    const code = cfg.fixedOtp || U.randomCode();
    await db.run('INSERT INTO otps (id,phone,code_hash,expires_at,created_at) VALUES (?,?,?,?,?)', [uid(), phone, U.hashCode(phone, code, cfg.secret), now() + 5 * 60e3, now()]);
    await sendSms(phone, `رمز التحقق في حراج: ${code}`);
    const exists = !!(await db.get('SELECT 1 AS x FROM users WHERE phone=?', [phone]));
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
    await db.run('UPDATE otps SET used=1 WHERE id=?', [otp.id]);
    if (!user) {
      const id = uid();
      await db.run("INSERT INTO users (id,phone,name,role,created_at) VALUES (?,?,?,'user',?)", [id, phone, newName, now()]);
      user = await db.get('SELECT * FROM users WHERE id=?', [id]);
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
  route('POST', '/api/uploads', true, async ({ user, body }) => {
    const buf = Buffer.from(String(body.data || ''), 'base64');
    if (buf.length < 100 || buf.length > 8 * 1024 * 1024) throw new HttpError(400, 'حجم الصورة كبير جداً (الحد 8MB)');
    let ext = null;
    if (buf[0] === 0xff && buf[1] === 0xd8) ext = 'jpg';
    else if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ext = 'png';
    else if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') ext = 'webp';
    if (!ext) throw new HttpError(400, 'يُسمح بصور JPG/PNG/WEBP فقط');
    const kind = body.kind === 'private' ? 'private' : 'public';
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
  route('POST', '/api/verifications', true, async ({ user, body }) => {
    const kind = body.kind === 'seller' ? 'seller' : body.kind === 'bidder' ? 'bidder' : null;
    if (!kind) throw new HttpError(400, 'نوع التوثيق غير صحيح');
    const idn = String(body.id_number || '').trim();
    if (!/^[12]\d{9}$/.test(idn)) throw new HttpError(400, 'رقم الهوية/الإقامة يتكون من 10 أرقام');
    if (!new RegExp(`^/api/files/${user.id}_[\\w-]+\\.(jpg|png|webp)$`).test(String(body.id_photo || ''))) throw new HttpError(400, 'أرفق صورة الهوية');
    const ex = await db.get('SELECT * FROM verifications WHERE user_id=? AND kind=?', [user.id, kind]);
    if (ex?.status === 'approved') throw new HttpError(400, 'حسابك موثّق مسبقاً');
    if (ex) await db.run("UPDATE verifications SET id_number=?, id_photo=?, status='pending', reject_reason=NULL, created_at=? WHERE id=?", [idn, body.id_photo, now(), ex.id]);
    else await db.run('INSERT INTO verifications (id,user_id,kind,id_number,id_photo,created_at) VALUES (?,?,?,?,?,?)', [uid(), user.id, kind, idn, body.id_photo, now()]);
    return { ok: true };
  });

  // --- المحفظة (رصيد لرسوم الدخول والباقة) ---
  route('GET', '/api/wallet', true, async ({ user }) => {
    const u = await db.get('SELECT wallet FROM users WHERE id=?', [user.id]);
    return {
      balance: u.wallet,
      txs: await db.all('SELECT amount,kind,ref,created_at FROM wallet_tx WHERE user_id=? ORDER BY created_at DESC LIMIT 40', [user.id]),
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
    mode: payMode(), min: 10, max: 5000,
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
  route('POST', '/api/package/buy', true, async ({ user }) => {
    const s = await S();
    const r = await db.run('UPDATE users SET wallet=wallet-? WHERE id=? AND wallet>=?', [s.package_fee, user.id, s.package_fee]);
    if (!r.changes) throw new HttpError(402, `رصيدك غير كافٍ، الباقة ${s.package_fee} ر.س`);
    const cur = (await db.get('SELECT package_until FROM users WHERE id=?', [user.id])).package_until || 0;
    const until = Math.max(now(), cur) + s.package_days * 86400e3;
    await db.run('UPDATE users SET package_until=? WHERE id=?', [until, user.id]);
    await db.run("INSERT INTO wallet_tx (id,user_id,amount,kind,created_at) VALUES (?,?,?,'package',?)", [uid(), user.id, -s.package_fee, now()]);
    return { package_until: until };
  });

  // ================= المزادات =================
  const photosOf = (a) => { try { return JSON.parse(a.photos); } catch { return []; } };
  function auctionCard(a) {
    const open = a.status === 'open' && a.end_at > now();
    return {
      id: a.id, title: a.title, condition: a.condition, photo: photosOf(a)[0] || null, start_price: a.start_price, price: a.current_price,
      bids_count: a.bids_count, end_at: a.end_at, is_open: open, status: open ? 'open' : a.status === 'open' ? 'closing' : a.status,
      final_price: a.final_price, zone_name: a.zone_name, category_name: a.category_name,
    };
  }
  const AUC_SELECT = 'SELECT a.*, z.name AS zone_name, c.name AS category_name FROM auctions a JOIN zones z ON z.id=a.zone_id LEFT JOIN categories c ON c.id=a.category_id';
  const canSee = (u, a) => isStaff(u) || a.seller_id === u.id || (u.zone_id && u.zone_id === a.zone_id);

  route('GET', '/api/auctions', true, async ({ user, query }) => {
    const scope = query.scope || 'home';
    const q = String(query.q || '').trim().slice(0, 40);
    const zoneWhere = isStaff(user) ? '' : ' AND a.zone_id=?', zp = isStaff(user) ? [] : [user.zone_id || '-'];
    const qWhere = q ? ' AND a.title LIKE ?' : '', qp = q ? [`%${q}%`] : [];
    const needLoc = !isStaff(user) && !user.zone_id && !['mine_selling', 'mine_bidding'].includes(scope);
    if (needLoc) return { need_location: true, items: [] };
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
    return { items: rows.map(auctionCard) };
  });

  async function auctionDetail(a, user) {
    const s = await S();
    const entry = await db.get('SELECT * FROM entries WHERE auction_id=? AND user_id=?', [a.id, user.id]);
    const bids = await db.all('SELECT b.amount,b.created_at,b.user_id,u.name FROM bids b JOIN users u ON u.id=b.user_id WHERE b.auction_id=? ORDER BY b.amount DESC, b.created_at ASC LIMIT 40', [a.id]);
    const seller = await db.get('SELECT name FROM users WHERE id=?', [a.seller_id]);
    const open = a.status === 'open' && a.end_at > now();
    const isSeller = a.seller_id === user.id;
    const isTop = a.top_bidder_id === user.id;
    const order = a.status === 'sold' && (isSeller || isTop || isStaff(user)) ? await db.get('SELECT id,status FROM orders WHERE auction_id=?', [a.id]) : null;
    return {
      ...auctionCard(a), description: a.description, photos: photosOf(a), shipping_by: a.shipping_by, min_increment: a.min_increment, duration_min: a.duration_min,
      start_at: a.start_at, seller_name: seller?.name, is_seller: isSeller, server_now: now(),
      next_min: a.bids_count ? a.current_price + a.min_increment : a.start_price,
      entered: !!entry, bids_left: entry ? Math.max(0, s.max_bids - entry.bids_used) : s.max_bids, max_bids: s.max_bids,
      is_top: isTop, has_package: !!(user.package_until && user.package_until > now()), entry_fee: s.entry_fee,
      is_winner: a.status === 'sold' && isTop, order,
      bids: bids.map((b, i) => ({ rank: i + 1, label: b.user_id === user.id ? 'أنت' : cleanName(b.name), amount: b.amount, at: b.created_at, mine: b.user_id === user.id })),
      can_bid: open && !isSeller && !!entry,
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
    const start_price = U.int(body.start_price, 1, 10000000, 'سعر بداية المزاد');
    const duration = U.int(body.duration_min, s.min_minutes, s.max_minutes, 'مدة المزاد (دقائق)');
    const shipping_by = body.shipping_by === 'seller' ? 'seller' : 'buyer';
    const condition = body.condition === 'new' ? 'new' : 'used';
    const cat = body.category_id ? await db.get('SELECT id FROM categories WHERE id=? AND active=1', [String(body.category_id)]) : null;
    if (!cat) throw new HttpError(400, 'اختر التصنيف');
    const photos = U.arr(body.photos, 5);
    if (!photos.length || photos.some((p) => !/^\/uploads\/public\/[\w.-]+$/.test(p))) throw new HttpError(400, 'أرفق صورة واحدة على الأقل (حتى 5 صور)');
    const open = await db.get("SELECT COUNT(*) AS n FROM auctions WHERE seller_id=? AND status='open'", [user.id]);
    if (open.n >= 20) throw new HttpError(400, 'وصلت للحد الأعلى من المزادات المفتوحة');
    const id = uid(), t = now();
    await db.run(
      `INSERT INTO auctions (id,seller_id,zone_id,category_id,title,description,condition,photos,start_price,current_price,min_increment,duration_min,start_at,end_at,shipping_by,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, user.id, fresh.zone_id, cat.id, title, description, condition, JSON.stringify(photos), start_price, start_price, s.min_increment, duration, t, t + duration * 60e3, shipping_by, t]);
    await recordDevice(user.id, ip, req.headers['x-device']);
    return { id };
  });

  route('POST', '/api/auctions/:id/cancel', true, async ({ user, params }) => {
    const a = await db.get('SELECT * FROM auctions WHERE id=?', [params.id]);
    if (!a || a.seller_id !== user.id) throw new HttpError(404, 'المزاد غير موجود');
    if (a.status !== 'open' || a.bids_count > 0) throw new HttpError(400, 'لا يمكن إلغاء مزاد عليه مزايدات');
    await db.run("UPDATE auctions SET status='cancelled' WHERE id=?", [a.id]);
    return { ok: true };
  });

  // الدخول للمزاد: قبول شروط الشحن ثم دفع رسوم الصالة (أو مجاناً بالباقة)
  route('POST', '/api/auctions/:id/enter', true, async ({ user, params, body, ip, req }) => {
    await assertNotBanned(ip, req.headers['x-device']);
    const a = await db.get('SELECT * FROM auctions WHERE id=?', [params.id]);
    if (!a || a.status !== 'open' || a.end_at <= now()) throw new HttpError(400, 'المزاد غير متاح');
    if (!canSee(user, a)) throw new HttpError(403, 'هذا المزاد خارج نطاق موقعك');
    if (a.seller_id === user.id) throw new HttpError(400, 'لا يمكنك دخول مزادك');
    if ((await verStatus(user.id)).bidder.status !== 'approved') throw new HttpError(403, 'يجب توثيق حسابك للمزايدة أولاً');
    const ex = await db.get('SELECT 1 AS x FROM entries WHERE auction_id=? AND user_id=?', [a.id, user.id]);
    if (ex) return { ok: true, already: true };
    if (body.accept_shipping !== true) throw new HttpError(400, `يجب الموافقة على أن الشحن ${a.shipping_by === 'seller' ? 'على البائع' : 'على المشتري'} للدخول`);
    const s = await S();
    const fresh = await db.get('SELECT wallet,package_until FROM users WHERE id=?', [user.id]);
    const viaPackage = fresh.package_until && fresh.package_until > now();
    await db.tx(async (t) => {
      if (!viaPackage && s.entry_fee > 0) {
        const r = await t.run('UPDATE users SET wallet=wallet-? WHERE id=? AND wallet>=?', [s.entry_fee, user.id, s.entry_fee]);
        if (!r.changes) throw new HttpError(402, `رصيدك غير كافٍ. رسوم الدخول ${s.entry_fee} ر.س`);
        await t.run("INSERT INTO wallet_tx (id,user_id,amount,kind,auction_id,created_at) VALUES (?,?,?,'entry_fee',?,?)", [uid(), user.id, -s.entry_fee, a.id, now()]);
      }
      await t.run('INSERT INTO entries (id,auction_id,user_id,fee,via,created_at) VALUES (?,?,?,?,?,?)', [uid(), a.id, user.id, viaPackage ? 0 : s.entry_fee, viaPackage ? 'package' : 'fee', now()]);
    });
    await recordDevice(user.id, ip, req.headers['x-device']);
    return { ok: true };
  });

  route('POST', '/api/auctions/:id/bid', true, async ({ user, params, body, ip, req }) => {
    if (!bidLimit(user.id)) throw new HttpError(429, 'مهلاً، مزايدات كثيرة');
    await assertNotBanned(ip, req.headers['x-device']);
    const amount = U.int(body.amount, 1, 100000000, 'مبلغ المزايدة');
    const s = await S();
    const out = await db.tx(async (t) => {
      const a = await t.get('SELECT * FROM auctions WHERE id=?', [params.id]);
      if (!a || a.status !== 'open' || a.end_at <= now()) throw new HttpError(400, 'انتهى المزاد');
      if (a.seller_id === user.id) throw new HttpError(400, 'لا يمكنك المزايدة على مزادك');
      const en = await t.get('SELECT * FROM entries WHERE auction_id=? AND user_id=?', [a.id, user.id]);
      if (!en) throw new HttpError(403, 'ادخل المزاد أولاً');
      if (en.bids_used >= s.max_bids) throw new HttpError(400, `استنفدت مزايداتك (${s.max_bids})`);
      if (a.top_bidder_id === user.id) throw new HttpError(400, 'مزايدتك هي الأعلى حالياً');
      const min = a.bids_count ? a.current_price + a.min_increment : a.start_price;
      if (amount < min) throw new HttpError(400, `أقل مزايدة مسموحة ${min} ر.س`);
      const r = await t.run('UPDATE entries SET bids_used=bids_used+1 WHERE id=? AND bids_used<?', [en.id, s.max_bids]);
      if (!r.changes) throw new HttpError(400, 'استنفدت مزايداتك');
      await t.run('INSERT INTO bids (id,auction_id,user_id,amount,created_at) VALUES (?,?,?,?,?)', [uid(), a.id, user.id, amount, now()]);
      await t.run('UPDATE auctions SET current_price=?, bids_count=bids_count+1, top_bidder_id=? WHERE id=?', [amount, user.id, a.id]);
      return { prev: a.top_bidder_id, title: a.title, id: a.id, seller: a.seller_id };
    });
    if (out.prev && out.prev !== user.id) ping(out.prev, 'تم تجاوز مزايدتك', `«${out.title}» وصل ${amount} ر.س`, `#/a/${out.id}`);
    ping(out.seller, 'مزايدة جديدة على مزادك', `«${out.title}» وصل ${amount} ر.س`, `#/a/${out.id}`);
    return auctionDetail(await db.get(`${AUC_SELECT} WHERE a.id=?`, [out.id]), user);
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
        if (!a.bids_count || !a.top_bidder_id) { await t.run("UPDATE auctions SET status='no_sale' WHERE id=?", [a.id]); return { a, none: true }; }
        const commission = Math.round((a.current_price * s.commission_pct) / 100);
        const oid = uid();
        await t.run("UPDATE auctions SET status='sold', final_price=? WHERE id=?", [a.current_price, a.id]);
        await t.run('INSERT INTO orders (id,auction_id,buyer_id,seller_id,price,commission,payout,pay_due_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          [oid, a.id, a.top_bidder_id, a.seller_id, a.current_price, commission, a.current_price - commission, now() + s.pay_hours * 3600e3, now()]);
        return { a, oid };
      });
      if (!res) continue;
      if (res.none) { await msg(res.a.seller_id, 'انتهى مزادك بدون مزايدات', `«${res.a.title}» انتهى دون مزايدين، يمكنك إعادة عرضه.`, `#/a/${res.a.id}`); continue; }
      await msg(res.a.top_bidder_id, '🎉 ثبت عليك المزاد', `«${res.a.title}» بمبلغ ${res.a.current_price} ر.س في ذمتك. ادفع خلال ${s.pay_hours} ساعة وإلا تُسجَّل عليك مخالفة.`, `#/o/${res.oid}`);
      await msg(res.a.seller_id, 'تم بيع سلعتك', `«${res.a.title}» بمبلغ ${res.a.current_price} ر.س. بانتظار دفع المشتري.`, `#/o/${res.oid}`);
    }
    // طلبات لم تُدفع في المهلة: مخالفة على المشتري
    const late = await db.all("SELECT o.*, a.title FROM orders o JOIN auctions a ON a.id=o.auction_id WHERE o.status='pending_payment' AND o.pay_due_at<=?", [now()]);
    for (const o of late) {
      const r = await db.run("UPDATE orders SET status='defaulted' WHERE id=? AND status='pending_payment'", [o.id]);
      if (!r.changes) continue;
      await db.run('UPDATE users SET violations=violations+1 WHERE id=?', [o.buyer_id]);
      const b = await db.get('SELECT violations FROM users WHERE id=?', [o.buyer_id]);
      const lim = (s || (await S())).violations_ban;
      await msg(o.buyer_id, 'مخالفة: عدم الدفع', `لم تدفع قيمة «${o.title}» في المهلة. مخالفات حسابك: ${b.violations}.`, `#/o/${o.id}`);
      await msg(o.seller_id, 'لم يدفع المشتري', `لم يدفع المشتري قيمة «${o.title}»، يمكنك إعادة عرض السلعة.`, `#/o/${o.id}`);
      if (b.violations >= lim) await db.run("UPDATE users SET active=0, ban_reason='تكرار عدم الدفع بعد ثبوت المزاد' WHERE id=?", [o.buyer_id]);
    }
  }

  // ================= الطلبات (ما بعد المزاد) =================
  const STAGES = ['pending_payment', 'payment_review', 'paid', 'shipped', 'received', 'released'];
  async function orderView(o, user) {
    const a = await db.get('SELECT title,photos,shipping_by,zone_id FROM auctions WHERE id=?', [o.auction_id]);
    const buyer = (await db.get('SELECT name,phone FROM users WHERE id=?', [o.buyer_id])) || { name: 'حساب محذوف', phone: '' };
    const seller = (await db.get('SELECT name,phone,iban FROM users WHERE id=?', [o.seller_id])) || { name: 'حساب محذوف', phone: '', iban: '' };
    const mine = user.id === o.buyer_id ? 'buyer' : user.id === o.seller_id ? 'seller' : 'staff';
    const s = await S();
    return {
      id: o.id, auction_id: o.auction_id, title: a.title, photo: photosOf(a)[0] || null, shipping_by: a.shipping_by, price: o.price, status: o.status,
      stage: STAGES.indexOf(o.status), me: mine, pay_due_at: o.pay_due_at, pay_ref: o.pay_ref, pay_photo: o.pay_photo, paid_at: o.paid_at,
      carrier: o.carrier, waybill: o.waybill, eta: o.eta, shipped_at: o.shipped_at, received_at: o.received_at, receive_photo: o.receive_photo,
      release_at: o.release_at, released_at: o.released_at, payout_ref: o.payout_ref, commission: mine !== 'buyer' ? o.commission : undefined,
      payout: mine !== 'buyer' ? o.payout : undefined, bank_info: s.bank_info, created_at: o.created_at,
      buyer_name: mine === 'buyer' ? buyer.name : cleanName(buyer.name), seller_name: seller.name,
      // بيانات التواصل تظهر للطرفين بعد الدفع فقط (لحماية الطرفين)
      contact: ['paid', 'shipped', 'received', 'released'].includes(o.status) && mine !== 'staff' ? (mine === 'buyer' ? { name: seller.name, phone: seller.phone } : { name: buyer.name, phone: buyer.phone }) : null,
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
    return { ...inv, item: a.title, party: u, paid_at: o.paid_at, seller_info: { name: s.invoice_name || 'منصة حراج', vat_no: s.invoice_vat_no, address: s.invoice_address } };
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
    const vat = Math.round((o.commission * s.vat_pct) / (100 + s.vat_pct)); // العمولة شاملة الضريبة
    await db.tx(async (t) => {
      const r = await t.run("UPDATE orders SET status='paid', paid_at=? WHERE id=? AND status='payment_review'", [now(), o.id]);
      if (!r.changes) throw new HttpError(409, 'تمت معالجة الطلب');
      await t.run('INSERT INTO invoices (id,no,order_id,kind,user_id,amount,commission,vat,net,title,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [uid(), await nextInvoiceNo(), o.id, 'buy', o.buyer_id, o.price, 0, 0, o.price, `شراء: ${a.title}`, now()]);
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
      period: query.period || 'day', from, to, vat_pct: s.vat_pct, orders_count: rows.length, sales_total: sales, entry_fees, packages, commission,
      platform_revenue: platform, vat_on_revenue: Math.round((platform * s.vat_pct) / (100 + s.vat_pct)), held_funds: held, released_in_period: released, rows,
    };
  });

  // ================= الدعم والمشرف العام =================
  route('GET', '/api/staff/verifications', ['support'], async ({ query }) => ({
    items: await db.all('SELECT v.*, u.name, u.phone FROM verifications v JOIN users u ON u.id=v.user_id WHERE v.status=? ORDER BY v.created_at ASC LIMIT 100', [query.status || 'pending']),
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
    await db.run("UPDATE auctions SET status='removed' WHERE seller_id=? AND status='open'", [u.id]);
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
  route('POST', '/api/admin/auctions/:id/remove', ['support'], async ({ params, body }) => {
    const a = await db.get('SELECT * FROM auctions WHERE id=?', [params.id]);
    if (!a || a.status !== 'open') throw new HttpError(400, 'المزاد غير مفتوح');
    const reason = U.str(body.reason, 3, 200, 'السبب');
    await db.run("UPDATE auctions SET status='removed' WHERE id=?", [a.id]);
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
  const BOT_NAMES = ['أبو سعود', 'سالم', 'منصور', 'ريم', 'بندر'];
  async function ensureBots(zoneId) {
    const ex = await db.all('SELECT id FROM users WHERE is_bot=1 AND zone_id=?', [zoneId]);
    if (ex.length >= 3) return ex;
    for (let k = ex.length; k < 3; k++) {
      const id = uid(), phone = `+96659${String(h32(zoneId + k)).slice(0, 8).padStart(8, '0')}`;
      if (await db.get('SELECT 1 AS x FROM users WHERE phone=?', [phone])) continue;
      await db.run("INSERT INTO users (id,phone,name,role,zone_id,is_bot,created_at) VALUES (?,?,?,'user',?,1,?)", [id, phone, `${BOT_NAMES[(h32(id) + k) % BOT_NAMES.length]} (تجريبي)`, zoneId, now()]);
      await db.run("INSERT INTO verifications (id,user_id,kind,id_number,id_photo,status,created_at) VALUES (?,?,'bidder','1000000000','bot','approved',?)", [uid(), id, now()]);
    }
    return db.all('SELECT id FROM users WHERE is_bot=1 AND zone_id=?', [zoneId]);
  }
  async function botTick() {
    if (!(await botsOn())) return;
    const s = await S(), fast = !!cfg.botFast;
    const open = await db.all("SELECT * FROM auctions WHERE status='open' AND end_at>?", [now() + (fast ? 0 : 8000)]);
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
            if (cur.status !== 'open' || cur.end_at <= now() || cur.top_bidder_id === bot.id || e2.bids_used >= s.max_bids) return;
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
    return { enabled: await botsOn(), count: (await db.get('SELECT COUNT(*) AS n FROM users WHERE is_bot=1')).n };
  });
  route('POST', '/api/admin/bots', true, async ({ user, body }) => {
    if (user.role !== 'admin') throw new HttpError(403, 'للمشرف العام فقط');
    await setSetting('bots_enabled', body.enabled ? '1' : '0');
    return { enabled: !!body.enabled };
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
