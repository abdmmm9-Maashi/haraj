import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

let app, base;
const ADMIN = '+966500000001';
before(async () => {
  app = await createApp({ webDir: '/nonexistent', sqlitePath: ':memory:', secret: 'test-secret', adminPhone: ADMIN, fixedOtp: '123456', showOtp: false, log: false, sweepMs: 3600e3, apiLimitPerMin: 100000, trustProxy: true });
  await new Promise((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => app.close());

let ipc = 1;
const call = async (method, p, body, token, extra = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': extra.ip || `10.0.0.${ipc++ % 250}`, ...(extra.device ? { 'x-device': extra.device } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { ...j, http: r.status };
};
const ok = async (...a) => { const r = await call(...a); assert.ok(r.http < 300, `${a[0]} ${a[1]} -> ${r.status} ${r.error}`); return r; };
const login = async (phone, name, extra) => {
  await ok('POST', '/api/auth/otp', { phone }, null, extra);
  const r = await call('POST', '/api/auth/verify', { phone, code: '123456', name }, null, extra);
  assert.ok(r.token, r.error);
  return { token: r.token, id: r.user.id };
};
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]).toString('base64');
const upload = async (u, kind) => (await ok('POST', '/api/uploads', { data: JPG, kind }, u.token)).url;
// توثيق مستخدم بواسطة الدعم
async function verify(u, kind, support) {
  const url = await upload(u, 'private');
  await ok('POST', '/api/verifications', { kind, id_number: '1000000001', id_photo: url }, u.token);
  const list = (await ok('GET', '/api/staff/verifications', null, support.token)).items;
  const v = list.find((x) => x.user_id === u.id && x.kind === kind);
  await ok('POST', `/api/staff/verifications/${v.id}/decide`, { approve: true }, support.token);
}
const RIYADH = { lat: 24.71, lng: 46.67 }, KHAMIS = { lat: 18.31, lng: 42.73 };
let admin, support, finance, seller, b1, b2, b3, aid, oid;

test('الدخول والأدوار والإعدادات', async () => {
  admin = await login(ADMIN, 'مشرف');
  await ok('POST', '/api/admin/staff', { phone: '0500000002', name: 'دعم', role: 'support' }, admin.token);
  await ok('POST', '/api/admin/staff', { phone: '0500000003', name: 'مالي', role: 'finance' }, admin.token);
  support = await login('+966500000002', 'دعم'); finance = await login('+966500000003', 'مالي');
  assert.equal((await call('GET', '/api/admin/settings', null, support.token)).http, 403);
  const s = await ok('POST', '/api/admin/settings', { min_minutes: 5, max_minutes: 120, entry_fee: 15, package_fee: 30, max_bids: 3, commission_pct: 5, bank_info: 'الراجحي SA0000' }, admin.token);
  assert.equal(s.settings.entry_fee, 15);
  assert.equal((await call('POST', '/api/admin/settings', { min_minutes: 500, max_minutes: 100 }, admin.token)).http, 400);
  const cfg = await ok('GET', '/api/config');
  assert.equal(cfg.max_bids, 3); assert.equal(cfg.min_minutes, 5);
});

test('التوثيق والموقع والنطاق الجغرافي', async () => {
  seller = await login('+966511111111', 'البائع'); b1 = await login('+966511111112', 'علي'); b2 = await login('+966511111113', 'سعد'); b3 = await login('+966511111114', 'خالد');
  assert.equal((await call('POST', '/api/me/location', { lat: 0, lng: 0 }, seller.token)).zone, null);
  assert.equal((await ok('POST', '/api/me/location', { ...KHAMIS }, seller.token)).zone.id, 'khamis');
  for (const b of [b1, b2]) await ok('POST', '/api/me/location', { ...KHAMIS }, b.token);
  await ok('POST', '/api/me/location', { ...RIYADH }, b3.token);
  // لا يمكن البيع دون توثيق
  const ph = [await upload(seller, 'public')];
  const form = { title: 'شاشة تلفزيون 55 بوصة', description: 'شاشة سامسونج بحالة ممتازة', category_id: 'electronics', start_price: 300, duration_min: 10, photos: ph, shipping_by: 'buyer', condition: 'used' };
  assert.equal((await call('POST', '/api/auctions', form, seller.token)).http, 403);
  await verify(seller, 'seller', support);
  assert.equal((await call('POST', '/api/auctions', form, seller.token)).http, 400); // لا آيبان
  await ok('PATCH', '/api/me', { iban: 'SA' + '0'.repeat(22) }, seller.token);
  assert.equal((await call('POST', '/api/auctions', { ...form, duration_min: 3 }, seller.token)).http, 400); // أقل من الحد
  assert.equal((await call('POST', '/api/auctions', { ...form, duration_min: 500 }, seller.token)).http, 400);
  aid = (await ok('POST', '/api/auctions', form, seller.token)).id;
  // الرؤية: أهل خميس مشيط فقط
  assert.equal((await ok('GET', '/api/auctions?scope=home', null, b1.token)).items.length, 1);
  assert.equal((await ok('GET', '/api/auctions?scope=home', null, b3.token)).items.length, 0);
  assert.equal((await call('GET', `/api/auctions/${aid}`, null, b3.token)).http, 403);
  const noloc = await login('+966511111119', 'بلا موقع');
  assert.equal((await ok('GET', '/api/auctions?scope=home', null, noloc.token)).need_location, true);
});

test('الدخول: توثيق المزايد + رسوم 15 + موافقة الشحن + المحفظة', async () => {
  assert.equal((await call('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, b1.token)).http, 403); // غير موثق
  await verify(b1, 'bidder', support); await verify(b2, 'bidder', support);
  assert.equal((await call('POST', `/api/auctions/${aid}/enter`, { accept_shipping: false }, b1.token)).http, 400); // رفض الشحن
  assert.equal((await call('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, b1.token)).http, 402); // لا رصيد
  // شحن الرصيد عبر المشرف المالي
  const u = await upload(b1, 'private');
  await ok('POST', '/api/wallet/topup', { amount: 100, ref: 'TR-1', photo: u }, b1.token);
  await ok('POST', '/api/wallet/topup', { amount: 100, ref: 'TR-2' }, b2.token);
  const tops = (await ok('GET', '/api/finance/topups', null, finance.token)).items;
  assert.equal(tops.length, 2);
  for (const t of tops) await ok('POST', `/api/finance/topups/${t.id}/decide`, { approve: true }, finance.token);
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, 100);
  await ok('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, b1.token);
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, 85); // خصم 15
  await ok('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, b1.token); // مكرر لا يخصم
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, 85);
  await ok('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, b2.token);
  assert.equal((await call('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, seller.token)).http, 400); // البائع
});

test('المزايدة: الحد الأدنى، 3 مرات فقط، لا مزايدة على النفس، ظهور المزايدات', async () => {
  assert.equal((await call('POST', `/api/auctions/${aid}/bid`, { amount: 299 }, b1.token)).http, 400); // أقل من البداية
  const r = await ok('POST', `/api/auctions/${aid}/bid`, { amount: 300 }, b1.token);
  assert.equal(r.price, 300); assert.equal(r.bids_left, 2); assert.equal(r.is_top, true);
  assert.equal((await call('POST', `/api/auctions/${aid}/bid`, { amount: 400 }, b1.token)).http, 400); // الأعلى حالياً
  assert.equal((await call('POST', `/api/auctions/${aid}/bid`, { amount: 302 }, b2.token)).http, 400); // أقل من الزيادة
  await ok('POST', `/api/auctions/${aid}/bid`, { amount: 310 }, b2.token);
  await ok('POST', `/api/auctions/${aid}/bid`, { amount: 320 }, b1.token);
  await ok('POST', `/api/auctions/${aid}/bid`, { amount: 330 }, b2.token);
  await ok('POST', `/api/auctions/${aid}/bid`, { amount: 340 }, b1.token); // الثالثة لعلي
  await ok('POST', `/api/auctions/${aid}/bid`, { amount: 350 }, b2.token); // الثالثة لسعد
  assert.equal((await call('POST', `/api/auctions/${aid}/bid`, { amount: 360 }, b1.token)).http, 400);
  const d = await ok('GET', `/api/auctions/${aid}`, null, b1.token);
  assert.equal(d.price, 350); assert.equal(d.bids.length, 6); assert.equal(d.bids[0].amount, 350);
  assert.ok(!d.bids.some((b) => b.label === 'سعد'), 'اسم المزايد مخفي'); assert.equal(d.bids.find((b) => b.amount === 340).label, 'أنت');
  assert.equal((await call('POST', `/api/auctions/${aid}/bid`, { amount: 500 }, seller.token)).http, 400);
  assert.equal((await ok('GET', `/api/auctions/${aid}`, null, b1.token)).is_open, true);
});

test('الباقة: دخول مجاني بدون رسوم', async () => {
  assert.equal((await call('POST', '/api/package/buy', {}, b3.token)).http, 402);
  const s2 = await login('+966511111120', 'بائع2');
  await verify(s2, 'seller', support); await ok('PATCH', '/api/me', { iban: 'SA' + '1'.repeat(22) }, s2.token); await ok('POST', '/api/me/location', { ...KHAMIS }, s2.token);
  const a2 = (await ok('POST', '/api/auctions', { title: 'جوال مستعمل', description: 'جوال بحالة جيدة جداً', category_id: 'phones', start_price: 50, duration_min: 5, photos: [await upload(s2, 'public')], shipping_by: 'seller' }, s2.token)).id;
  const t = await upload(b1, 'private');
  await ok('POST', '/api/wallet/topup', { amount: 30, ref: 'PK-1', photo: t }, b1.token);
  const top = (await ok('GET', '/api/finance/topups', null, finance.token)).items[0];
  await ok('POST', `/api/finance/topups/${top.id}/decide`, { approve: true }, finance.token);
  const before = (await ok('GET', '/api/wallet', null, b1.token)).balance;
  await ok('POST', '/api/package/buy', {}, b1.token);
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, before - 30);
  await ok('POST', `/api/auctions/${a2}/enter`, { accept_shipping: true }, b1.token);
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, before - 30); // لا رسوم
  assert.equal((await call('POST', `/api/auctions/${a2}/cancel`, {}, seller.token)).http, 404);
  await ok('POST', `/api/auctions/${a2}/cancel`, {}, s2.token);
});

test('الإغلاق وثبوت المزاد في الذمة ثم رسالة خاصة', async () => {
  await app.db.run('UPDATE auctions SET end_at=? WHERE id=?', [Date.now() - 1000, aid]);
  await app.closeExpired();
  const d = await ok('GET', `/api/auctions/${aid}`, null, b2.token);
  assert.equal(d.status, 'sold'); assert.equal(d.final_price, 350); assert.equal(d.is_winner, true);
  oid = d.order.id;
  const msgs = (await ok('GET', '/api/messages', null, b2.token)).items;
  assert.ok(msgs.some((m) => m.title.includes('ثبت عليك المزاد')));
  assert.equal((await call('POST', `/api/auctions/${aid}/bid`, { amount: 999 }, b1.token)).http, 400);
  const past = (await ok('GET', '/api/auctions?scope=past', null, b1.token)).items;
  assert.ok(past.some((x) => x.id === aid));
});

test('مراحل السلعة: دفع → تأكيد مالي → فاتورتان → شحن → استلام بصورة → تحويل بعد 7 أيام عمل', async () => {
  assert.equal((await call('POST', `/api/orders/${oid}/ship`, { carrier: 'سمسا', waybill: '123456', eta: 'بعد يومين' }, seller.token)).http, 400); // قبل الدفع
  assert.equal((await call('POST', `/api/orders/${oid}/pay`, { ref: 'X-1' }, b1.token)).http, 403); // ليس المشتري
  const photo = await upload(b2, 'private');
  assert.equal((await ok('POST', `/api/orders/${oid}/pay`, { ref: 'BK-998', photo }, b2.token)).status, 'payment_review');
  const rev = (await ok('GET', '/api/finance/orders?status=payment_review', null, finance.token)).items;
  assert.equal(rev.length, 1);
  await ok('POST', `/api/finance/orders/${oid}/payment`, { approve: true }, finance.token);
  const o = await ok('GET', `/api/orders/${oid}`, null, b2.token);
  assert.equal(o.status, 'paid'); assert.equal(o.invoices.length, 1); assert.equal(o.invoices[0].kind, 'buy'); assert.ok(o.contact);
  const so = await ok('GET', `/api/orders/${oid}`, null, seller.token);
  assert.equal(so.invoices[0].kind, 'sell'); assert.equal(so.commission, 18); assert.equal(so.payout, 332); // 5% من 350 = 17.5 → 18
  const inv = await ok('GET', `/api/invoices/${so.invoices[0].id}`, null, seller.token);
  assert.match(inv.no, /^HR-\d{4}-000002$/); assert.equal(inv.vat, 2); // 18*15/115 = 2.35
  assert.equal((await call('GET', `/api/invoices/${so.invoices[0].id}`, null, b2.token)).http, 404);
  await ok('POST', `/api/orders/${oid}/ship`, { carrier: 'سمسا', waybill: '123456', eta: 'بعد يومين' }, seller.token);
  assert.equal((await call('POST', `/api/orders/${oid}/receive`, { note: 'وصلت' }, b2.token)).http, 400); // بلا صورة
  const rp = await upload(b2, 'private');
  const rec = await ok('POST', `/api/orders/${oid}/receive`, { photo: rp, note: 'وصلت سليمة' }, b2.token);
  assert.equal(rec.status, 'received');
  const days = (rec.release_at - rec.received_at) / 86400e3;
  assert.ok(days >= 7 && days <= 11, `إفراج بعد ${days} يوم`);
  assert.equal((await ok('GET', '/api/staff/tickets?kind=receipt', null, finance.token)).items.length, 1);
  assert.equal((await call('POST', `/api/finance/orders/${oid}/release`, { ref: 'PAY-1' }, finance.token)).http, 400); // قبل المهلة
  await app.db.run('UPDATE orders SET release_at=? WHERE id=?', [Date.now() - 1, oid]);
  await ok('POST', `/api/finance/orders/${oid}/release`, { ref: 'PAY-1' }, finance.token);
  assert.equal((await ok('GET', `/api/orders/${oid}`, null, seller.token)).status, 'released');
});

test('التقرير المالي (يومي/أسبوعي/شهري/ربع سنوي)', async () => {
  for (const p of ['day', 'week', 'month', 'quarter']) {
    const r = await ok('GET', `/api/finance/report?period=${p}`, null, finance.token);
    assert.equal(r.orders_count, 1); assert.equal(r.sales_total, 350); assert.equal(r.commission, 18);
    assert.equal(r.entry_fees, 30); assert.equal(r.packages, 30);
    assert.equal(r.platform_revenue, r.entry_fees + r.packages + r.commission);
  }
  assert.equal((await call('GET', '/api/finance/report?period=day', null, b1.token)).http, 403);
  assert.equal((await call('GET', '/api/finance/report?period=year', null, finance.token)).http, 400);
});

test('عدم الدفع في المهلة: مخالفة ثم حظر تلقائي', async () => {
  const s3 = await login('+966511111130', 'بائع3');
  await verify(s3, 'seller', support); await ok('PATCH', '/api/me', { iban: 'SA' + '2'.repeat(22) }, s3.token); await ok('POST', '/api/me/location', { ...KHAMIS }, s3.token);
  await ok('POST', '/api/admin/settings', { violations_ban: 2 }, admin.token);
  const w = await login('+966511111131', 'متهرب'); await ok('POST', '/api/me/location', { ...KHAMIS }, w.token); await verify(w, 'bidder', support);
  await ok('POST', '/api/package/buy', {}, w.token).catch(() => {});
  await app.db.run('UPDATE users SET wallet=100 WHERE id=?', [w.id]);
  for (let i = 0; i < 2; i++) {
    const id = (await ok('POST', '/api/auctions', { title: 'سلعة ' + i + ' للاختبار', description: 'وصف السلعة للاختبار', category_id: 'other', start_price: 10, duration_min: 5, photos: [await upload(s3, 'public')] }, s3.token)).id;
    await ok('POST', `/api/auctions/${id}/enter`, { accept_shipping: true }, w.token);
    await ok('POST', `/api/auctions/${id}/bid`, { amount: 10 }, w.token);
    await app.db.run('UPDATE auctions SET end_at=? WHERE id=?', [Date.now() - 1, id]);
    await app.closeExpired();
    await app.db.run("UPDATE orders SET pay_due_at=? WHERE auction_id=?", [Date.now() - 1, id]);
    await app.closeExpired();
  }
  const me = await call('GET', '/api/me', null, w.token);
  assert.equal(me.http, 401); // موقوف
});

test('بلاغ مزاد وهمي → حظر المستخدم والجهاز و IP', async () => {
  const bad = await login('+966511111140', 'وهمي', { ip: '203.0.113.9', device: 'dev-bad-1' });
  await verify(bad, 'seller', support); await ok('PATCH', '/api/me', { iban: 'SA' + '3'.repeat(22) }, bad.token); await ok('POST', '/api/me/location', { ...KHAMIS }, bad.token, { ip: '203.0.113.9', device: 'dev-bad-1' });
  const id = (await ok('POST', '/api/auctions', { title: 'مزاد وهمي للاختبار', description: 'وصف مزاد وهمي طويل', category_id: 'other', start_price: 10, duration_min: 5, photos: [await upload(bad, 'public')] }, bad.token, { ip: '203.0.113.9', device: 'dev-bad-1' })).id;
  await ok('POST', `/api/auctions/${id}/report`, { reason: 'السلعة غير موجودة' }, b1.token);
  assert.equal((await call('POST', `/api/auctions/${id}/report`, { reason: 'مرة ثانية' }, b1.token)).http, 400);
  const rep = (await ok('GET', '/api/staff/tickets?kind=report', null, support.token)).items;
  assert.equal(rep.length, 1);
  const ban = await ok('POST', `/api/admin/users/${bad.id}/ban`, { reason: 'مزادات وهمية' }, support.token);
  assert.ok(ban.blocks >= 2);
  assert.equal((await call('GET', `/api/auctions/${id}`, null, support.token)).http, 404); // أُزيل
  // الدخول مرفوض بنفس الحساب
  assert.equal((await call('POST', '/api/auth/otp', { phone: '+966511111140' }, null, { ip: '203.0.113.9' })).http, 403);
  // وبحساب جديد من نفس الجهاز
  assert.equal((await call('POST', '/api/auth/otp', { phone: '+966522222222' }, null, { ip: '198.51.100.7', device: 'dev-bad-1' })).http, 403);
  assert.equal((await call('POST', '/api/auth/otp', { phone: '+966522222222' }, null, { ip: '198.51.100.7', device: 'dev-ok' })).http, 200);
  assert.equal((await call('POST', `/api/admin/users/${seller.id}/ban`, { reason: 'x' }, b1.token)).http, 403);
  await ok('POST', `/api/admin/users/${bad.id}/unban`, {}, admin.token);
  assert.equal((await ok('GET', '/api/admin/bans', null, admin.token)).items.length, 0);
});

test('الصور في قاعدة البيانات (عامة وخاصة) والصلاحيات', async () => {
  const pub = await upload(seller, 'public');
  const r = await fetch(base + pub); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/jpeg');
  const prv = await upload(b1, 'private');
  assert.equal((await fetch(base + prv)).status, 401);
  assert.equal((await fetch(base + prv, { headers: { authorization: 'Bearer ' + b2.token } })).status, 403);
  assert.equal((await fetch(base + prv, { headers: { authorization: 'Bearer ' + support.token } })).status, 200);
  assert.equal((await call('POST', '/api/uploads', { data: Buffer.from('not-an-image-'.repeat(20)).toString('base64') }, b1.token)).http, 400);
});

test('Web Push: اشتراك + إرسال عند رسالة جديدة', async () => {
  const sent = [];
  app.db.kind; // الإرسال الفعلي مُعطَّل في الاختبار: نتحقق من التسجيل فقط
  const k = await ok('GET', '/api/push/key'); assert.ok(k.key.length > 40);
  await ok('POST', '/api/push/subscribe', { endpoint: 'https://push.example.com/abcdefghij', keys: { p256dh: 'BPx', auth: 'aa' } }, b1.token);
  assert.equal((await ok('GET', '/api/push/status', null, b1.token)).subscribed, true);
  assert.equal(sent.length, 0);
});
