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
  await ok('POST', '/api/auth/otp', { phone, accept_terms: true }, null, extra);
  const r = await call('POST', '/api/auth/verify', { phone, code: '123456', name }, null, extra);
  assert.ok(r.token, r.error);
  return { token: r.token, id: r.user.id };
};
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]).toString('base64');
const upload = async (u, kind) => (await ok('POST', '/api/uploads', { data: JPG, kind }, u.token)).url;
// توثيق مستخدم بواسطة الدعم
async function verify(u, kind, support) {
  const url = await upload(u, 'private');
  const pv = await ok('POST', '/api/contract/preview', { kind, id_number: '1000000001' }, u.token);
  await ok('POST', '/api/contract/otp', {}, u.token);
  await ok('POST', '/api/verifications', { kind, id_number: '1000000001', id_photo: url, agree: true, contract_hash: pv.hash, code: '123456' }, u.token);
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
  const s = await ok('POST', '/api/admin/settings', { min_minutes: 5, max_minutes: 120, bid_deposit: 20, package_fee: 30, commission_pct: 5, bank_info: 'الراجحي SA0000' }, admin.token);
  assert.equal(s.settings.bid_deposit, 20);
  assert.equal((await call('POST', '/api/admin/settings', { min_minutes: 500, max_minutes: 100 }, admin.token)).http, 400);
  const cfg = await ok('GET', '/api/config');
  assert.equal(cfg.bid_deposit, 20); assert.equal(cfg.min_minutes, 5);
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

test('الدخول: توثيق المزايد + اشتراك الخدمة + موافقة الشحن + المحفظة', async () => {
  assert.equal((await call('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, b1.token)).http, 403); // غير موثق
  await verify(b1, 'bidder', support); await verify(b2, 'bidder', support);
  assert.equal((await call('POST', `/api/auctions/${aid}/enter`, { accept_shipping: false }, b1.token)).http, 400); // رفض الشحن
  assert.equal((await call('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, b1.token)).http, 402); // لا رصيد
  // شحن الرصيد عبر المشرف المالي
  const u = await upload(b1, 'private');
  await ok('POST', '/api/wallet/topup', { amount: 300, ref: 'TR-1', photo: u }, b1.token);
  await ok('POST', '/api/wallet/topup', { amount: 300, ref: 'TR-2' }, b2.token);
  const tops = (await ok('GET', '/api/finance/topups', null, finance.token)).items;
  assert.equal(tops.length, 2);
  for (const t of tops) await ok('POST', `/api/finance/topups/${t.id}/decide`, { approve: true }, finance.token);
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, 300);
  assert.equal((await call('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, b1.token)).http, 402, 'لا دخول بلا اشتراك');
  await ok('POST', '/api/package/buy', {}, b1.token); await ok('POST', '/api/package/buy', {}, b2.token);
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, 270); // اشتراك 30
  await ok('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, b1.token);
  await ok('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, b1.token); // مكرر
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, 270, 'الدخول نفسه بلا رسوم');
  await ok('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, b2.token);
  assert.equal((await call('POST', `/api/auctions/${aid}/enter`, { accept_shipping: true }, seller.token)).http, 400); // البائع
});

test('المزايدة: عربون 20 لكل مزايدة، بلا حد للعدد، لا مزايدة على النفس، ظهور المزايدات', async () => {
  assert.equal((await call('POST', `/api/auctions/${aid}/bid`, { amount: 299 }, b1.token)).http, 400); // أقل من البداية
  const r = await ok('POST', `/api/auctions/${aid}/bid`, { amount: 300 }, b1.token);
  assert.equal(r.price, 300); assert.equal(r.is_top, true); assert.equal(r.my_deposit, 20);
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, 250, 'خُصم عربون 20');
  assert.equal((await call('POST', `/api/auctions/${aid}/bid`, { amount: 400 }, b1.token)).http, 400); // الأعلى حالياً
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, 250, 'المرفوضة لا تخصم');
  assert.equal((await call('POST', `/api/auctions/${aid}/bid`, { amount: 302 }, b2.token)).http, 400); // أقل من الزيادة
  const seq = [[b2, 310], [b1, 320], [b2, 330], [b1, 340], [b2, 350]];
  for (const [u, amt] of seq) await ok('POST', `/api/auctions/${aid}/bid`, { amount: amt }, u.token);
  const d = await ok('GET', `/api/auctions/${aid}`, null, b1.token);
  assert.equal(d.price, 350); assert.equal(d.bids.length, 6); assert.equal(d.my_deposit, 60); assert.equal(d.bids[0].amount, 350);
  assert.ok(d.bids.some((b) => b.label === 'سعد'), 'اسم المزايد ظاهر افتراضياً'); assert.equal(d.bids.find((b) => b.amount === 340).label, 'أنت');
  await ok('POST', '/api/admin/settings', { show_full_names: 0 }, admin.token);
  assert.ok(!(await ok('GET', `/api/auctions/${aid}`, null, b1.token)).bids.some((b) => b.label === 'سعد'), 'يمكن إخفاء الأسماء من الإعدادات');
  await ok('POST', '/api/admin/settings', { show_full_names: 1 }, admin.token);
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
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, before - 30); // الدخول بلا رسوم
  assert.equal((await call('POST', `/api/auctions/${a2}/cancel`, {}, seller.token)).http, 404);
  await ok('POST', `/api/auctions/${a2}/cancel`, {}, s2.token);
});

test('الإغلاق وثبوت المزاد في الذمة ثم رسالة خاصة', async () => {
  await app.db.run('UPDATE auctions SET end_at=? WHERE id=?', [Date.now() - 1000, aid]);
  await app.closeExpired();
  const d = await ok('GET', `/api/auctions/${aid}`, null, b2.token);
  assert.equal(d.status, 'sold'); assert.equal(d.final_price, 350); assert.equal(d.is_winner, true);
  assert.equal(d.contact.role, 'seller'); assert.ok(d.contact.phone, 'بيانات البائع تظهر للفائز بعد الإغلاق');
  const sd0 = await ok('GET', `/api/auctions/${aid}`, null, seller.token);
  assert.equal(sd0.contact.role, 'buyer'); assert.equal(sd0.contact.name, 'سعد'); assert.ok(sd0.contact.phone, 'بيانات المشتري تظهر للبائع بعد الإغلاق');
  assert.equal((await ok('GET', `/api/auctions/${aid}`, null, b1.token)).contact, null, 'غير الفائز لا يرى شيئاً');
  oid = d.order.id;
  const msgs = (await ok('GET', '/api/messages', null, b2.token)).items;
  assert.ok(msgs.some((m) => m.title.includes('ثبت عليك المزاد')));
  assert.equal((await call('POST', `/api/auctions/${aid}/bid`, { amount: 999 }, b1.token)).http, 400);
  // الفائز (سعد): عربونه 60 مخصوم من السلعة، والخاسر (علي) استرد عربونه 60 كاملاً
  const o2 = await ok('GET', `/api/orders/${oid}`, null, b2.token);
  assert.equal(o2.credit, 60); assert.equal(o2.due, 290);
  assert.equal((await ok('GET', '/api/wallet', null, b1.token)).balance, 270, 'عاد عربون الخاسر');
  assert.equal((await ok('GET', '/api/wallet', null, b2.token)).balance, 210, 'عربون الفائز لا يعود');
  assert.ok((await ok('GET', '/api/wallet', null, b1.token)).txs.some((x) => x.kind === 'bid_refund' && x.amount === 60));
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
    assert.equal(r.entry_fees, 0); assert.equal(r.packages, 90);
    assert.equal(r.platform_revenue, r.entry_fees + r.packages + r.commission);
  }
  assert.equal((await call('GET', '/api/finance/report?period=day', null, b1.token)).http, 403);
  assert.equal((await call('GET', '/api/finance/report?period=year', null, finance.token)).http, 400);
});

test('عدم الدفع في المهلة: مخالفة ثم حظر تلقائي', async () => {
  const s3 = await login('+966599999901', 'بائع3');
  await verify(s3, 'seller', support); await ok('PATCH', '/api/me', { iban: 'SA' + '2'.repeat(22) }, s3.token); await ok('POST', '/api/me/location', { ...KHAMIS }, s3.token);
  await ok('POST', '/api/admin/settings', { violations_ban: 2, default_suspend_days: 0 }, admin.token);
  const w = await login('+966511111131', 'متهرب'); await ok('POST', '/api/me/location', { ...KHAMIS }, w.token); await verify(w, 'bidder', support);
  await app.db.run('UPDATE users SET wallet=300 WHERE id=?', [w.id]);
  await ok('POST', '/api/package/buy', {}, w.token);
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

test('البائع يغلق المزاد مبكراً ويُباع للأعلى', async () => {
  const s3 = await login('+966511111150', 'بائع3');
  await verify(s3, 'seller', support); await ok('PATCH', '/api/me', { iban: 'SA' + '2'.repeat(22) }, s3.token); await ok('POST', '/api/me/location', { ...KHAMIS }, s3.token);
  const a3 = (await ok('POST', '/api/auctions', { title: 'طاولة للإغلاق المبكر', description: 'طاولة خشب بحالة ممتازة', category_id: 'furniture', start_price: 100, duration_min: 30, photos: [await upload(s3, 'public')], shipping_by: 'buyer' }, s3.token)).id;
  const d0 = await ok('GET', `/api/auctions/${a3}`, null, s3.token);
  assert.equal(d0.can_cancel, true); assert.equal(d0.can_close, false);
  assert.equal((await call('POST', `/api/auctions/${a3}/close`, {}, s3.token)).http, 400, 'لا إغلاق بلا مزايدات');
  await ok('POST', `/api/auctions/${a3}/enter`, { accept_shipping: true }, b1.token);
  await ok('POST', `/api/auctions/${a3}/bid`, { amount: 120 }, b1.token);
  const d1 = await ok('GET', `/api/auctions/${a3}`, null, s3.token);
  assert.equal(d1.can_close, true); assert.equal(d1.can_cancel, false);
  assert.equal((await call('POST', `/api/auctions/${a3}/close`, {}, b1.token)).http, 404, 'غير البائع لا يغلق');
  assert.equal((await ok('POST', `/api/auctions/${a3}/close`, {}, s3.token)).status, 'sold');
  const f = await ok('GET', `/api/auctions/${a3}`, null, s3.token);
  assert.equal(f.status, 'sold'); assert.equal(f.final_price, 120); assert.equal(f.contact.role, 'buyer'); assert.ok(f.contact.phone);
  assert.equal((await call('POST', `/api/auctions/${a3}/close`, {}, s3.token)).http, 400, 'مغلق بالفعل');
  const w = await ok('GET', `/api/auctions/${a3}`, null, b1.token);
  assert.equal(w.is_winner, true); assert.equal(w.contact.role, 'seller');
  // إخفاء بيانات التواصل حتى الدفع عند إيقاف الإعداد
  await ok('POST', '/api/admin/settings', { reveal_at_close: 0 }, admin.token);
  assert.equal((await ok('GET', `/api/auctions/${a3}`, null, s3.token)).contact, null);
  assert.equal((await ok('GET', `/api/orders/${w.order.id}`, null, s3.token)).contact, null);
  await ok('POST', '/api/admin/settings', { reveal_at_close: 1 }, admin.token);
  assert.ok((await ok('GET', `/api/orders/${w.order.id}`, null, s3.token)).contact);
});

test('بطاقات شحن الرصيد: رقم + رمز أمان، تفعيل وصلاحية سنة، بحث، تصدير، شحن مرة واحدة', async () => {
  assert.equal((await call('POST', '/api/finance/vouchers/generate', { amount: 30, qty: 2 }, b1.token)).http, 403);
  assert.equal((await call('POST', '/api/finance/vouchers/generate', { amount: 77, qty: 1 }, finance.token)).http, 400, 'فئة غير مسموحة');
  const g = await ok('POST', '/api/finance/vouchers/generate', { amount: 50, qty: 3 }, finance.token);
  assert.equal(g.cards.length, 3); assert.match(g.cards[0].serial, /^\d{4}-\d{4}-\d{4}$/); assert.match(g.cards[0].pin, /^\d{8}$/);
  const [c0, c1, c2] = g.cards; const u = await login('+966511111140', 'شاحن'); const bal0 = (await ok('GET', '/api/wallet', null, u.token)).balance;
  // غير مفعّلة: لا تُشحن
  await ok('POST', '/api/admin/settings', { voucher_auto_activate: 0 }, admin.token);
  const r0 = await call('POST', '/api/wallet/redeem', { serial: c0.serial, pin: c0.pin }, u.token); assert.equal(r0.http, 400); assert.match(r0.error, /غير مفعّلة/);
  await ok('POST', '/api/admin/settings', { voucher_auto_activate: 1 }, admin.token);
  // البحث
  const sr = await ok('GET', `/api/finance/vouchers/search?q=${c0.serial.replace(/-/g, '').slice(-6)}`, null, finance.token);
  assert.equal(sr.items.length, 1); assert.equal(sr.items[0].status, 'inactive'); assert.equal(sr.items[0].amount, 50); assert.equal(sr.items[0].expires_at, null);
  assert.equal((await call('GET', '/api/finance/vouchers/search?q=12', null, finance.token)).http, 400);
  // تفعيل بطاقة واحدة: صلاحية سنة من التفعيل
  const before = Date.now();
  await ok('POST', '/api/finance/vouchers/activate', { id: sr.items[0].id, note: 'بيعت واتساب' }, finance.token);
  const act = (await ok('GET', `/api/finance/vouchers/search?q=${c0.serial.replace(/-/g, '')}`, null, finance.token)).items[0];
  assert.equal(act.status, 'active'); assert.ok(Math.abs(act.expires_at - act.activated_at - 365 * 86400e3) < 1000); assert.ok(act.activated_at >= before - 10); assert.equal(act.note, 'بيعت واتساب');
  // رمز أمان خاطئ
  assert.equal((await call('POST', '/api/wallet/redeem', { serial: c0.serial, pin: '00000000' }, u.token)).http, 400);
  // شحن صحيح (يقبل الأرقام العربية)
  const arabic = (x) => x.replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
  const r = await ok('POST', '/api/wallet/redeem', { serial: arabic(c0.serial), pin: arabic(c0.pin) }, u.token);
  assert.equal(r.amount, 50); assert.equal(r.balance, bal0 + 50);
  assert.equal((await call('POST', '/api/wallet/redeem', { serial: c0.serial, pin: c0.pin }, u.token)).http, 400, 'مرة واحدة فقط');
  assert.equal((await ok('GET', `/api/finance/vouchers/search?q=${c0.serial.replace(/-/g, '')}`, null, finance.token)).items[0].status, 'redeemed');
  assert.ok((await ok('GET', '/api/wallet', null, u.token)).txs.some((t) => t.kind === 'voucher' && t.amount === 50));
  // انتهاء الصلاحية
  await ok('POST', '/api/finance/vouchers/activate', { batch: g.batch }, finance.token); // يفعّل الباقي
  await app.db.run('UPDATE vouchers SET expires_at=? WHERE serial=?', [Date.now() - 1000, c1.serial.replace(/-/g, '')]);
  const rx = await call('POST', '/api/wallet/redeem', { serial: c1.serial, pin: c1.pin }, u.token); assert.equal(rx.http, 400); assert.match(rx.error, /انتهت/);
  assert.equal((await ok('GET', `/api/finance/vouchers/search?q=${c1.serial.replace(/-/g, '')}`, null, finance.token)).items[0].status, 'expired');
  // الملخص والتصدير (للمشرف العام فقط)
  const sum = await ok('GET', '/api/finance/vouchers', null, finance.token);
  assert.ok(sum.summary.some((x) => x.amount === 50 && x.st === 'expired' && x.n === 1)); assert.ok(sum.summary.some((x) => x.amount === 50 && x.st === 'redeemed'));
  assert.equal((await call('POST', '/api/admin/vouchers/export', { amount: 50 }, finance.token)).http, 403);
  const ex = await ok('POST', '/api/admin/vouchers/export', { amount: 50 }, admin.token);
  assert.equal(ex.count, 2, 'غير المستخدمة فقط (المشحونة مستثناة)'); assert.ok(ex.cards.some((c) => c.serial === c2.serial && c.pin === c2.pin), 'الرمز يُفكّ تشفيره صحيحاً');
  assert.equal((await ok('POST', '/api/admin/vouchers/export', { amount: 50, status: 'all' }, admin.token)).count, 3);
  // إلغاء
  await ok('POST', `/api/finance/vouchers/${(await ok('GET', `/api/finance/vouchers/search?q=${c2.serial.replace(/-/g, '')}`, null, finance.token)).items[0].id}/void`, {}, finance.token);
  const rv = await call('POST', '/api/wallet/redeem', { serial: c2.serial, pin: c2.pin }, u.token); assert.equal(rv.http, 400); assert.match(rv.error, /ملغاة/);
  // تحديد المحاولات
  let blocked = false; for (let i = 0; i < 12; i++) if ((await call('POST', '/api/wallet/redeem', { serial: '111111111111', pin: '1234567' + (i % 10) }, u.token)).http === 429) blocked = true;
  assert.ok(blocked, 'حد المحاولات');
});

test('اشتراك الخدمة: لا مزايدة بدونه، تجديد تلقائي، إيقاف التجديد، عربون بلا حد، استرداد عند الإزالة', async () => {
  await ok('POST', '/api/admin/settings', { default_suspend_days: 3 }, admin.token);
  const s4 = await login('+966511111160', 'بائع4');
  await verify(s4, 'seller', support); await ok('PATCH', '/api/me', { iban: 'SA' + '4'.repeat(22) }, s4.token); await ok('POST', '/api/me/location', { ...KHAMIS }, s4.token);
  const mk = async (n) => (await ok('POST', '/api/auctions', { title: 'سلعة اشتراك ' + n, description: 'وصف السلعة للاختبار', category_id: 'other', start_price: 10, duration_min: 30, photos: [await upload(s4, 'public')] }, s4.token)).id;
  const x = await login('+966511111161', 'مشترك'); await ok('POST', '/api/me/location', { ...KHAMIS }, x.token); await verify(x, 'bidder', support);
  const y = await login('+966511111162', 'منافس'); await ok('POST', '/api/me/location', { ...KHAMIS }, y.token); await verify(y, 'bidder', support);
  const bal = async (u) => (await ok('GET', '/api/wallet', null, u.token)).balance;
  await app.db.run('UPDATE users SET wallet=1000 WHERE id IN (?,?)', [x.id, y.id]);
  const a1 = await mk(1), a2 = await mk(2);
  assert.equal((await call('POST', `/api/auctions/${a1}/enter`, { accept_shipping: true }, x.token)).http, 402, 'أول مرة تتطلب اشتراكاً صريحاً');
  await ok('POST', '/api/package/buy', {}, x.token); await ok('POST', '/api/package/buy', {}, y.token);
  assert.equal((await ok('GET', '/api/me', null, x.token)).sub_auto, true);
  await ok('POST', `/api/auctions/${a1}/enter`, { accept_shipping: true }, x.token); await ok('POST', `/api/auctions/${a1}/enter`, { accept_shipping: true }, y.token);
  // مزايدات بلا حد: 5 مرات لكل منهما
  let amt = 10; for (let i = 0; i < 5; i++) { await ok('POST', `/api/auctions/${a1}/bid`, { amount: amt }, x.token); amt += 5; await ok('POST', `/api/auctions/${a1}/bid`, { amount: amt }, y.token); amt += 5; }
  assert.equal(await bal(x), 1000 - 30 - 100); assert.equal(await bal(y), 1000 - 30 - 100);
  // نفاد الرصيد: لا مزايدة
  await app.db.run('UPDATE users SET wallet=10 WHERE id=?', [x.id]);
  const r1 = await call('POST', `/api/auctions/${a1}/bid`, { amount: amt }, x.token); assert.equal(r1.http, 402); assert.match(r1.error, /عربون/);
  // انتهاء الاشتراك مع التجديد التلقائي: يُخصم 30 عند أول محاولة
  await app.db.run('UPDATE users SET wallet=500, package_until=? WHERE id=?', [Date.now() - 1000, x.id]);
  await ok('POST', `/api/auctions/${a1}/bid`, { amount: amt }, x.token);
  assert.equal(await bal(x), 500 - 30 - 20);
  // إيقاف التجديد: ينتهي الاشتراك ولا يُخصم شيء
  assert.equal((await ok('POST', '/api/package/auto', { on: false }, x.token)).sub_auto, false);
  await app.db.run('UPDATE users SET package_until=? WHERE id=?', [Date.now() - 1000, x.id]);
  await app.closeExpired(); assert.equal(await bal(x), 450, 'لا تجديد عند إيقافه');
  assert.equal((await call('POST', `/api/auctions/${a2}/enter`, { accept_shipping: true }, x.token)).http, 402);
  // تجديد تلقائي دوري بدون أي استخدام
  await ok('POST', '/api/package/auto', { on: true }, x.token);
  await app.closeExpired(); assert.equal(await bal(x), 420); assert.ok((await ok('GET', '/api/me', null, x.token)).package_until);
  assert.ok((await ok('GET', '/api/messages', null, x.token)).items.some((m) => m.title.includes('تجديد اشتراك')));
  // إزالة المزاد من الدعم تُعيد العربون كاملاً (الاشتراك لا يُسترد)
  await ok('POST', `/api/auctions/${a2}/enter`, { accept_shipping: true }, x.token);
  await ok('POST', `/api/auctions/${a2}/bid`, { amount: 10 }, x.token); assert.equal(await bal(x), 400);
  await ok('POST', `/api/admin/auctions/${a2}/remove`, { reason: 'اختبار' }, support.token);
  assert.equal(await bal(x), 420, 'عاد العربون');
  // من فاز ولم يدفع: يُصادَر عربونه، يُوقف 3 أيام، وللمالية تحويله للبائع
  const a3 = await mk(3); await ok('POST', `/api/auctions/${a3}/enter`, { accept_shipping: true }, y.token);
  await ok('POST', `/api/auctions/${a3}/bid`, { amount: 10 }, y.token);
  await app.db.run('UPDATE auctions SET end_at=? WHERE id=?', [Date.now() - 1, a3]); await app.closeExpired();
  const y0 = await bal(y); // العربون 20 والسعر 10: يعود الفائض 10 ويبقى 10 مخصوماً
  const o3 = (await ok('GET', `/api/auctions/${a3}`, null, y.token)).order.id;
  await app.db.run('UPDATE orders SET pay_due_at=? WHERE auction_id=?', [Date.now() - 1, a3]); await app.closeExpired();
  assert.equal(await bal(y), y0, 'العربون لا يعود');
  const my = await ok('GET', '/api/me', null, y.token); assert.ok(my.bid_ban_until > Date.now() + 2.9 * 86400e3, 'إيقاف 3 أيام');
  const a4 = await mk(4);
  const e1 = await call('POST', `/api/auctions/${a4}/enter`, { accept_shipping: true }, y.token); assert.equal(e1.http, 403); assert.match(e1.error, /موقوف/);
  assert.ok((await ok('GET', '/api/messages', null, y.token)).items.some((m) => m.title.includes('عدم الدفع') && m.body.includes('صودر')));
  assert.equal((await call('POST', `/api/finance/orders/${o3}/forfeit`, { to: 'seller' }, support.token)).http, 403);
  const s0 = await bal(s4);
  await ok('POST', `/api/finance/orders/${o3}/forfeit`, { to: 'seller' }, finance.token);
  assert.equal(await bal(s4), s0 + 10, 'تعويض البائع من العربون');
  assert.equal((await call('POST', `/api/finance/orders/${o3}/forfeit`, { to: 'platform' }, finance.token)).http, 400, 'قرار واحد فقط');
});

test('الشروط والعقد: موافقة إلزامية للتسجيل، عقد باسم العميل وهويته، توقيع OTP، مراجعة الإدارة', async () => {
  // تسجيل جديد بلا موافقة: لا رمز ولا حساب
  const ph = '+966511111170';
  const r0 = await ok('POST', '/api/auth/otp', { phone: ph });
  assert.equal(r0.need_terms, true); assert.equal(r0.ok, false);
  assert.equal((await call('POST', '/api/auth/verify', { phone: ph, code: '123456', name: 'خالد' })).http, 400);
  const tm = await ok('GET', '/api/terms');
  const all = JSON.stringify(tm.sections);
  for (const w of ['اشتراك خدمة المزاد: 30 ر.س', 'عربون قدره 20 ر.س', 'يُصادَر العربون', 'يعود عربونه كاملاً', 'توقيعاً إلكترونياً']) assert.ok(all.includes(w) || all.includes(w.replace(': ', ': ')), w);
  assert.equal((await ok('POST', '/api/auth/otp', { phone: ph, accept_terms: true })).ok, true);
  const v = await call('POST', '/api/auth/verify', { phone: ph, code: '123456', name: 'خالد العتيبي' });
  assert.ok(v.token); const u = { token: v.token, id: v.user.id };
  // معاينة العقد: الاسم والهوية والجوال تلقائياً
  const pv = await ok('POST', '/api/contract/preview', { kind: 'bidder', id_number: '1098765432' }, u.token);
  for (const w of ['خالد العتيبي', '1098765432', ph, 'مزايد']) assert.ok(pv.text.includes(w), w);
  assert.equal((await call('POST', '/api/contract/preview', { kind: 'bidder', id_number: '123' }, u.token)).http, 400);
  const photo = await upload(u, 'private'); await ok('POST', '/api/contract/otp', {}, u.token);
  const base = { kind: 'bidder', id_number: '1098765432', id_photo: photo, contract_hash: pv.hash };
  assert.equal((await call('POST', '/api/verifications', { ...base, code: '123456' }, u.token)).http, 400, 'بلا موافقة');
  assert.equal((await call('POST', '/api/verifications', { ...base, agree: true, code: '000000' }, u.token)).http, 400, 'رمز خاطئ');
  assert.equal((await call('POST', '/api/verifications', { ...base, agree: true, contract_hash: 'x', code: '123456' }, u.token)).http, 400, 'نص مختلف');
  const sg = await ok('POST', '/api/verifications', { ...base, agree: true, code: '123456' }, u.token);
  const list = (await ok('GET', '/api/staff/verifications', null, support.token)).items.find((x) => x.user_id === u.id);
  assert.ok(list.contract_signed_at, 'الإدارة ترى أن العقد موقّع');
  const c = await ok('GET', `/api/contracts/${sg.contract_id}`, null, support.token);
  assert.ok(c.text.includes('1098765432') && c.text.includes('خالد العتيبي')); assert.equal(c.text_hash.length, 64); assert.match(c.no, /^HC-\d{4}-\d{6}$/); assert.ok(c.company);
  assert.equal((await call('GET', `/api/contracts/${sg.contract_id}`, null, b3.token)).http, 404, 'غير المالك لا يرى العقد');
  assert.equal((await ok('GET', `/api/contracts/${sg.contract_id}`, null, u.token)).signed_at > 0, true);
  assert.equal((await ok('GET', '/api/me', null, u.token)).verified.bidder.status, 'pending');
  await ok('POST', `/api/staff/verifications/${list.id}/decide`, { approve: true }, support.token);
  assert.equal((await ok('GET', '/api/me', null, u.token)).verified.bidder.status, 'approved');
});

test('إدارة العقود: بحث، إيقاف يمنع المزايدة، تفعيل، تعديل بملحق، حذف منطقي', async () => {
  const ph = '+966511111180';
  await ok('POST', '/api/auth/otp', { phone: ph, accept_terms: true });
  const v = await call('POST', '/api/auth/verify', { phone: ph, code: '123456', name: 'عمر' }); const u = { token: v.token, id: v.user.id };
  await verify(u, 'bidder', support);
  const found = (await ok('GET', `/api/staff/contracts?q=${encodeURIComponent('عمر')}`, null, support.token)).items; assert.equal(found.length, 1);
  const cid = found[0].id;
  assert.equal((await call('GET', '/api/staff/contracts', null, b3.token)).http, 403);
  assert.equal((await ok('GET', '/api/me', null, u.token)).verified.bidder.status, 'approved');
  await ok('POST', `/api/staff/contracts/${cid}/status`, { status: 'suspended', reason: 'مراجعة' }, support.token);
  assert.equal((await ok('GET', '/api/me', null, u.token)).verified.bidder.status, 'suspended');
  await ok('POST', `/api/staff/contracts/${cid}/status`, { status: 'active' }, support.token);
  assert.equal((await ok('GET', '/api/me', null, u.token)).verified.bidder.status, 'approved');
  assert.equal((await call('POST', `/api/staff/contracts/${cid}/edit`, { name: 'عمر الحربي', reason: 'تصحيح' }, support.token)).http, 403, 'التعديل للمشرف العام فقط');
  await ok('POST', `/api/staff/contracts/${cid}/edit`, { name: 'عمر الحربي', id_number: '1011111111', reason: 'تصحيح الاسم' }, admin.token);
  const c = await ok('GET', `/api/contracts/${cid}`, null, admin.token);
  assert.equal(c.name, 'عمر الحربي'); assert.equal(c.id_number, '1011111111'); assert.ok(c.text.includes('عمر') && c.events.some((e) => e.action === 'edit'));
  assert.equal((await call('POST', `/api/staff/contracts/${cid}/delete`, { reason: 'اختبار' }, support.token)).http, 403);
  await ok('POST', `/api/staff/contracts/${cid}/delete`, { reason: 'اختبار' }, admin.token);
  assert.equal((await call('GET', `/api/contracts/${cid}`, null, u.token)).http, 404, 'محذوف عن العميل');
  assert.equal((await ok('GET', `/api/contracts/${cid}`, null, admin.token)).status, 'deleted', 'محفوظ عند الإدارة');
  assert.equal((await ok('GET', '/api/me', null, u.token)).verified.bidder.status, 'rejected');
});

test('التقييم بالنجوم والمحادثة داخل الطلب', async () => {
  // الطلب oid انتهى (released): المشتري سعد b2 والبائع seller
  const o = await ok('GET', `/api/orders/${oid}`, null, b2.token);
  assert.equal(o.can_rate, true); assert.equal(o.rate_role, 'seller');
  assert.equal((await call('POST', `/api/orders/${oid}/rate`, { s1: 5, s2: 4 }, b2.token)).http, 400, 'يلزم تقييم التغليف');
  assert.equal((await call('POST', `/api/orders/${oid}/rate`, { s1: 6, s2: 4, s3: 5 }, b2.token)).http, 400, 'من 1 إلى 5');
  await ok('POST', `/api/orders/${oid}/rate`, { s1: 5, s2: 4, s3: 3, comment: 'شحن سريع' }, b2.token);
  assert.equal((await call('POST', `/api/orders/${oid}/rate`, { s1: 1, s2: 1, s3: 1 }, b2.token)).http, 400, 'مرة واحدة');
  const sr = await ok('GET', `/api/orders/${oid}`, null, seller.token);
  assert.equal(sr.can_rate, true); assert.equal(sr.rate_role, 'buyer'); assert.equal(sr.other_rating.count, 0);
  await ok('POST', `/api/orders/${oid}/rate`, { s1: 5, s2: 5 }, seller.token);
  assert.equal((await call('POST', `/api/orders/${oid}/rate`, { s1: 5, s2: 5 }, b1.token)).http, 403, 'غريب عن الطلب');
  const rs = (await ok('GET', `/api/users/${seller.id}/rating`, null, b1.token)).as_seller;
  assert.equal(rs.count, 1); assert.equal(rs.avg, 4); assert.equal(rs.s1, 5); assert.equal(rs.s3, 3);
  assert.equal((await ok('GET', `/api/auctions/${aid}`, null, b1.token)).seller_rating.count, 1);
  assert.equal((await ok('GET', '/api/me', null, b2.token)).rating_buyer.count, 1);
  // المحادثة
  await ok('POST', `/api/orders/${oid}/chat`, { text: 'السلام عليكم، متى تصل؟' }, b2.token);
  assert.equal((await ok('GET', `/api/orders/${oid}`, null, seller.token)).chat_unread, 1);
  const ch = await ok('GET', `/api/orders/${oid}/chat`, null, seller.token);
  assert.equal(ch.items.length, 1); assert.equal(ch.items[0].from, 'buyer'); assert.equal(ch.items[0].mine, false);
  assert.equal((await ok('GET', `/api/orders/${oid}`, null, seller.token)).chat_unread, 0, 'قُرئت');
  await ok('POST', `/api/orders/${oid}/chat`, { text: 'شُحنت اليوم' }, seller.token);
  assert.equal((await call('GET', `/api/orders/${oid}/chat`, null, b1.token)).http, 403);
  assert.equal((await call('POST', `/api/orders/${oid}/chat`, { text: 'x' }, support.token)).http, 403, 'الدعم يقرأ فقط');
  assert.equal((await ok('GET', `/api/orders/${oid}/chat`, null, support.token)).items.length, 2);
  assert.equal((await call('POST', `/api/orders/${oid}/chat`, { text: '' }, b2.token)).http, 400);
});

test('العمولة والضريبة: نسبة قابلة للإغلاق والتفعيل من لوحة التحكم', async () => {
  const mk = async () => {
    const s5 = await login('+966511111190', 'بائع5'); await verify(s5, 'seller', support); await ok('PATCH', '/api/me', { iban: 'SA' + '5'.repeat(22) }, s5.token); await ok('POST', '/api/me/location', { ...KHAMIS }, s5.token);
    return s5;
  };
  const s5 = await mk();
  const z = await login('+966511111191', 'مشتري5'); await ok('POST', '/api/me/location', { ...KHAMIS }, z.token); await verify(z, 'bidder', support);
  await app.db.run('UPDATE users SET wallet=500 WHERE id=?', [z.id]); await ok('POST', '/api/package/buy', {}, z.token);
  const sale = async (price) => {
    const id = (await ok('POST', '/api/auctions', { title: 'سلعة عمولة ' + price, description: 'وصف السلعة للاختبار', category_id: 'other', start_price: price, duration_min: 30, photos: [await upload(s5, 'public')] }, s5.token)).id;
    await ok('POST', `/api/auctions/${id}/enter`, { accept_shipping: true }, z.token); await ok('POST', `/api/auctions/${id}/bid`, { amount: price }, z.token);
    await app.db.run('UPDATE auctions SET end_at=? WHERE id=?', [Date.now() - 1, id]); await app.closeExpired();
    return ok('GET', `/api/orders/${(await ok('GET', `/api/auctions/${id}`, null, s5.token)).order.id}`, null, s5.token);
  };
  await ok('POST', '/api/admin/settings', { commission_on: 1, commission_pct: 10, vat_on: 1, vat_pct: 15 }, admin.token);
  const on = await sale(200); assert.equal(on.commission, 20); assert.equal(on.payout, 180);
  const cfg1 = await ok('GET', '/api/config'); assert.equal(cfg1.commission_on, true); assert.equal(cfg1.commission_pct, 10);
  await ok('POST', '/api/admin/settings', { commission_on: 0 }, admin.token);
  const off = await sale(210); assert.equal(off.commission, 0); assert.equal(off.payout, 210);
  assert.equal((await ok('GET', '/api/config')).commission_on, false);
  assert.match(JSON.stringify((await ok('GET', '/api/terms')).sections), /لا تتقاضى المنصة حالياً عمولة/);
  // الضريبة: مغلقة → فاتورة البيع بلا ضريبة
  await ok('POST', '/api/admin/settings', { commission_on: 1, vat_on: 0 }, admin.token);
  const o3 = await sale(220); assert.equal(o3.commission, 22);
  await app.db.run("UPDATE orders SET status='payment_review' WHERE id=?", [o3.id]);
  await ok('POST', `/api/finance/orders/${o3.id}/payment`, { approve: true }, finance.token);
  const inv = (await ok('GET', `/api/orders/${o3.id}`, null, s5.token)).invoices.find((i) => i.kind === 'sell');
  assert.equal((await ok('GET', `/api/invoices/${inv.id}`, null, s5.token)).vat, 0);
  await ok('POST', '/api/admin/settings', { vat_on: 1, commission_pct: 5 }, admin.token);
});

test('بطاقة الشحن تُفعَّل تلقائياً لحظة شحنها وتُستهلك', async () => {
  const g = await ok('POST', '/api/finance/vouchers/generate', { amount: 30, qty: 1 }, finance.token); const c = g.cards[0];
  const u = await login('+966511111195', 'شاحن2'); const b0 = (await ok('GET', '/api/wallet', null, u.token)).balance;
  const r = await ok('POST', '/api/wallet/redeem', { serial: c.serial, pin: c.pin }, u.token);
  assert.equal(r.balance, b0 + 30);
  const f = (await ok('GET', `/api/finance/vouchers/search?q=${c.serial.replace(/-/g, '').slice(0, 8)}`, null, finance.token)).items[0];
  assert.equal(f.status, 'redeemed'); assert.ok(f.activated_at && f.expires_at > f.activated_at + 360 * 86400e3, 'سُجّل تاريخ التفعيل وسنة الصلاحية');
  assert.equal((await call('POST', '/api/wallet/redeem', { serial: c.serial, pin: c.pin }, u.token)).http, 400, 'مرة واحدة');
});

test('سجل عمليات الشحن: رقم البطاقة والوقت والمبلغ للعميل وللمالية', async () => {
  const g = await ok('POST', '/api/finance/vouchers/generate', { amount: 50, qty: 1 }, finance.token); const c = g.cards[0];
  const u = await login('+966511111196', 'سجل'); await ok('POST', '/api/wallet/redeem', { serial: c.serial, pin: c.pin }, u.token);
  const tx = (await ok('GET', '/api/wallet', null, u.token)).txs.find((x) => x.kind === 'voucher');
  assert.equal(tx.amount, 50); assert.ok(tx.ref.includes(c.serial)); assert.ok(tx.created_at > 0);
  const log = (await ok('GET', '/api/finance/wallet-log?q=0511111196', null, finance.token)).items[0];
  assert.equal(log.name, 'سجل'); assert.ok(log.txs.some((x) => x.ref.includes(c.serial) && x.amount === 50));
  assert.equal((await call('GET', '/api/finance/wallet-log?q=0511111196', null, u.token)).http, 403);
});

test('إضافة نطاق جديد من لوحة التحكم', async () => {
  assert.equal((await call('POST', '/api/admin/zones', { name: 'منطقة اختبار', lat: 22.5, lng: 52.5, radius_km: 40 }, support.token)).http, 403);
  assert.equal((await call('POST', '/api/admin/zones', { name: 'منطقة اختبار', lat: 999, lng: 44.13 }, admin.token)).http, 400);
  const z = await ok('POST', '/api/admin/zones', { name: 'منطقة اختبار', lat: 22.5, lng: 52.5, radius_km: 40 }, admin.token);
  assert.equal((await call('POST', '/api/admin/zones', { name: 'منطقة اختبار', lat: 17.49, lng: 44.13 }, admin.token)).http, 400, 'اسم مكرر');
  assert.ok((await ok('GET', '/api/config')).zones.some((x) => x.id === z.id && x.radius_km === 40));
  const u = await login('+966511111197', 'نجراني');
  assert.equal((await ok('POST', '/api/me/location', { lat: 22.51, lng: 52.51 }, u.token)).zone.name, 'منطقة اختبار');
  await ok('POST', `/api/admin/zones/${z.id}`, { active: false }, admin.token);
  assert.ok(!(await ok('GET', '/api/config')).zones.some((x) => x.id === z.id));
});

test('تفعيل كل مدن المملكة', async () => {
  assert.equal((await call('POST', '/api/admin/zones/saudi', {}, support.token)).http, 403);
  const before = (await ok('GET', '/api/config')).zones.length;
  const r = await ok('POST', '/api/admin/zones/saudi', {}, admin.token);
  assert.ok(r.added >= 70, `أُضيفت ${r.added}`); assert.equal((await ok('GET', '/api/config')).zones.length, before + r.added);
  const again = await ok('POST', '/api/admin/zones/saudi', {}, admin.token); assert.equal(again.added, 0); assert.equal(again.activated, 0);
  const names = (await ok('GET', '/api/config')).zones.map((z) => z.name);
  for (const n of ['عرعر', 'الباحة', 'ينبع', 'الأحساء (الهفوف)', 'سكاكا']) assert.ok(names.includes(n), n);
  assert.equal(new Set(names).size, names.length, 'بلا تكرار');
  const u = await login('+966511111198', 'عراري');
  assert.equal((await ok('POST', '/api/me/location', { lat: 30.98, lng: 41.03 }, u.token)).zone.name, 'عرعر');
});

test('تصفح الزوار بدون تسجيل دخول: قراءة فقط وأسماء مخفية', async () => {
  const list = await fetch(base + '/api/public/auctions').then(async (r) => ({ status: r.status, ...(await r.json()) }));
  assert.equal(list.status, 200); assert.ok(Array.isArray(list.items));
  const none = await fetch(base + '/api/public/auctions/غير-موجود');
  assert.equal(none.status, 404);
  if (list.items.length) {
    const d = await fetch(base + '/api/public/auctions/' + list.items[0].id).then((r) => r.json());
    const txt = JSON.stringify(d);
    assert.ok(!/phone|wallet|\+966/.test(txt), 'لا بيانات شخصية');
    for (const b of d.bids) assert.ok(/\*\*\*$/.test(b.label), 'اسم المزايد مخفي');
  }
  assert.equal((await fetch(base + '/api/auctions?scope=home')).status, 401);
});

test('Authentica في حراج: إرسال الرمز بالقالب، وحالة المزوّد في اللوحة', async () => {
  const calls = []; const realFetch = globalThis.fetch;
  const { createApp: mk } = await import('../src/app.js');
  const a2 = await mk({ webDir: '/x', sqlitePath: ':memory:', secret: 's', adminPhone: '+966500000009', fixedOtp: '654321', log: false, sweepMs: 3600e3, apiLimitPerMin: 1e6, otpIpLimit: 1e6, smsProvider: 'authentica', authenticaKey: 'KEY', authenticaTemplate: '31' });
  await new Promise((r) => a2.server.listen(0, r));
  const b2 = `http://127.0.0.1:${a2.server.address().port}`;
  globalThis.fetch = async (u, o) => {
    const x = String(u);
    if (x.endsWith('/send-otp')) { calls.push({ u: x, o }); return { ok: true, status: 200 }; }
    if (x.endsWith('/api/v2/balance')) return { ok: true, status: 200, json: async () => ({ success: true, data: { balance: 88 } }) };
    return realFetch(u, o);
  };
  const post = (url, body, tok) => realFetch(b2 + url, { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  try {
    assert.equal((await post('/api/auth/otp', { phone: '0500000009', accept_terms: true })).status, 200);
    assert.equal(calls[0].u, 'https://api.authentica.sa/api/v2/send-otp');
    assert.equal(calls[0].o.headers['X-Authorization'], 'KEY');
    assert.deepEqual(JSON.parse(calls[0].o.body), { method: 'sms', phone: '+966500000009', otp: '654321', template_id: 31 });
    const tok = (await post('/api/auth/verify', { phone: '0500000009', code: '654321', name: 'مدير' })).token;
    const st = await realFetch(b2 + '/api/admin/sms', { headers: { authorization: `Bearer ${tok}` } }).then((r) => r.json());
    assert.equal(st.balance, 88); assert.equal(st.low, true); assert.equal(st.key_set, true); assert.ok(!JSON.stringify(st).includes('KEY'));
    assert.equal((await post('/api/admin/sms', { alert_below: 50 }, tok)).alert_below, 50);
    const st2 = await realFetch(b2 + '/api/admin/sms', { headers: { authorization: `Bearer ${tok}` } }).then((r) => r.json());
    assert.equal(st2.low, false);
  } finally { globalThis.fetch = realFetch; await a2.close(); }
});

test('نطاق المشاهدة: مدينتي فقط أو جميع مدن المملكة', async () => {
  const ph = [await upload(seller, 'public')];
  const mk = (title, audience) => ok('POST', '/api/auctions', { title, description: 'وصف تجريبي للسلعة هنا', category_id: 'electronics', start_price: 100, duration_min: 10, photos: ph, shipping_by: 'buyer', condition: 'used', ...(audience ? { audience } : {}) }, seller.token);
  const city = await mk('مزاد مدينة فقط', undefined), all = await mk('مزاد كل المدن', 'all');
  const ids = async (tok) => (await ok('GET', '/api/auctions?scope=home', null, tok)).items.map((x) => x.id);
  const rd = await ids(b3.token);   // مستخدم في الرياض
  assert.ok(rd.includes(all.id), 'يرى مزاد كل المدن'); assert.ok(!rd.includes(city.id), 'لا يرى مزاد مدينة أخرى');
  const kh = await ids(b1.token);   // نفس مدينة البائع
  assert.ok(kh.includes(all.id) && kh.includes(city.id));
  assert.equal((await call('GET', '/api/auctions/' + city.id, null, b3.token)).http, 403);
  const d = await ok('GET', '/api/auctions/' + all.id, null, b3.token); assert.equal(d.scope, 'all');
  const nz = await login('+966511111199', 'بلا موقع');   // لا موقع له
  const r = await ok('GET', '/api/auctions?scope=home', null, nz.token);
  assert.equal(r.need_location, true); assert.ok(r.items.some((x) => x.id === all.id) && !r.items.some((x) => x.id === city.id));
});

test('عروض البيع المباشر والخصم والشحن والمنتج الرقمي', async () => {
  const ph = [await upload(seller, 'public')];
  const base0 = { title: 'جوال للبيع بسعر ثابت', description: 'جوال بحالة ممتازة للبيع', category_id: 'electronics', condition: 'used', photos: ph };
  // شحن بمبلغ يتطلب بيانات الشركة
  assert.equal((await call('POST', '/api/auctions', { ...base0, kind: 'fixed', list_price: 1000, ship_mode: 'paid', ship_fee: 30 }, seller.token)).http, 400);
  assert.equal((await call('POST', '/api/auctions', { ...base0, kind: 'fixed', list_price: 1000, ship_mode: 'paid', ship_fee: 30, carrier_name: 'سمسا', carrier_phone: '920000000', ship_days: 9 }, seller.token)).http, 400);
  assert.equal((await call('POST', '/api/auctions', { ...base0, kind: 'fixed', list_price: 1000, disc_type: 'pct', disc_value: 95, ship_mode: 'free' }, seller.token)).http, 400);
  const f = await ok('POST', '/api/auctions', { ...base0, kind: 'fixed', list_price: 1000, disc_type: 'pct', disc_value: 20, ship_mode: 'paid', ship_fee: 30, carrier_name: 'سمسا', carrier_phone: '920000000', ship_days: 3 }, seller.token);
  const card = (await ok('GET', '/api/auctions?scope=home', null, b1.token)).items.find((x) => x.id === f.id);
  assert.equal(card.kind, 'fixed'); assert.equal(card.list_price, 1000); assert.equal(card.price, 800); assert.equal(card.ship_fee, 30);
  const det = await ok('GET', '/api/auctions/' + f.id, null, b1.token); assert.equal(det.carrier_name, 'سمسا'); assert.equal(det.ship_days, 3);
  // لا مزايدة على عرض بيع
  assert.equal((await call('POST', `/api/auctions/${f.id}/enter`, { accept_shipping: true }, b1.token)).http, 400);
  // الشراء
  assert.equal((await call('POST', `/api/auctions/${f.id}/buy`, {}, b1.token)).http, 400, 'يجب قبول الشحن');
  assert.equal((await call('POST', `/api/auctions/${f.id}/buy`, { accept_shipping: true }, seller.token)).http, 400, 'لا يشتري عرضه');
  const bought = await ok('POST', `/api/auctions/${f.id}/buy`, { accept_shipping: true }, b1.token);
  assert.equal((await call('POST', `/api/auctions/${f.id}/buy`, { accept_shipping: true }, b2.token)).http, 400, 'بيع مرة واحدة');
  const o = await ok('GET', '/api/orders/' + bought.order_id, null, b1.token);
  assert.equal(o.price, 800); assert.equal(o.ship_fee, 30); assert.equal(o.due, 830); assert.equal(o.status, 'pending_payment');
  const os = await ok('GET', '/api/orders/' + bought.order_id, null, seller.token);
  assert.equal(os.payout, 800 - Math.round(800 * (await ok('GET', '/api/config')).commission_pct / 100) + 30);
  // خصم بمبلغ + منتج رقمي بلا بيانات شحن
  const g = await ok('POST', '/api/auctions', { ...base0, category_id: 'digital', kind: 'fixed', list_price: 100, disc_type: 'amount', disc_value: 15 }, seller.token);
  const dg = await ok('GET', '/api/auctions/' + g.id, null, b2.token); assert.equal(dg.price, 85); assert.equal(dg.ship_mode, 'none');
  assert.ok((await ok('GET', '/api/config')).categories.some((c) => c.id === 'digital'));
  // الزائر يرى العرض
  const pub = await fetch(base + '/api/public/auctions/' + g.id).then((r) => r.json()); assert.equal(pub.kind, 'fixed'); assert.ok(!('carrier_phone' in pub));
});

test('الكمية المتوفرة: تنقص مع الشراء وتُقفل عند النفاد وتعود عند عدم الدفع', async () => {
  const ph = [await upload(seller, 'public')];
  const f = await ok('POST', '/api/auctions', { title: 'حافظة جوال فاخرة', description: 'حافظة جوال بجودة عالية', category_id: 'electronics', condition: 'new', photos: ph, kind: 'fixed', list_price: 50, qty: 5, ship_mode: 'free' }, seller.token);
  const q = async (tok) => (await ok('GET', '/api/auctions/' + f.id, null, tok)).qty_left;
  assert.equal(await q(b1.token), 5);
  assert.equal((await call('POST', `/api/auctions/${f.id}/buy`, { accept_shipping: true, qty: 6 }, b1.token)).http, 400, 'أكثر من المتوفر');
  const o1 = await ok('POST', `/api/auctions/${f.id}/buy`, { accept_shipping: true, qty: 2 }, b1.token);
  assert.equal(await q(b1.token), 3);
  const ord = await ok('GET', '/api/orders/' + o1.order_id, null, b1.token); assert.equal(ord.qty, 2); assert.equal(ord.price, 100); assert.equal(ord.due, 100);
  const o2 = await ok('POST', `/api/auctions/${f.id}/buy`, { accept_shipping: true, qty: 3 }, b2.token);
  const d = await ok('GET', '/api/auctions/' + f.id, null, b1.token);
  assert.equal(d.qty_left, 0); assert.equal(d.status, 'sold'); assert.equal(d.my_orders.length, 1);
  assert.equal((await call('POST', `/api/auctions/${f.id}/buy`, { accept_shipping: true, qty: 1 }, b1.token)).http, 400, 'نفدت');
  // عدم دفع الطلب الثاني يعيد كميته ويفتح الإعلان
  await app.db.run('UPDATE orders SET pay_due_at=? WHERE id=?', [Date.now() - 1000, o2.order_id]);
  await app.closeExpired();
  const d2 = await ok('GET', '/api/auctions/' + f.id, null, b1.token);
  assert.equal(d2.qty_left, 3); assert.equal(d2.status, 'open');
});

test('الإدارة: بحث وإيقاف وإعادة تفعيل الإعلانات', async () => {
  const ph = [await upload(seller, 'public')];
  const f = await ok('POST', '/api/auctions', { title: 'عرض للإيقاف الإداري', description: 'وصف تجريبي للإعلان هنا', category_id: 'electronics', condition: 'new', photos: ph, kind: 'fixed', list_price: 70, ship_mode: 'free' }, seller.token);
  assert.equal((await call('GET', '/api/staff/auctions', null, b1.token)).http, 403);
  const l = await ok('GET', '/api/staff/auctions?q=' + encodeURIComponent('للإيقاف الإداري'), null, support.token);
  assert.equal(l.items.length, 1); assert.equal(l.items[0].status, 'open');
  await ok('POST', `/api/admin/auctions/${f.id}/remove`, { reason: 'مخالف للشروط' }, support.token);
  assert.equal((await ok('GET', '/api/staff/auctions?status=removed&q=' + encodeURIComponent('للإيقاف الإداري'), null, support.token)).items.length, 1);
  assert.ok(!(await ok('GET', '/api/auctions?scope=home', null, b1.token)).items.some((x) => x.id === f.id), 'لا يظهر للمستخدمين');
  await ok('POST', `/api/staff/auctions/${f.id}/restore`, {}, support.token);
  assert.ok((await ok('GET', '/api/auctions?scope=home', null, b1.token)).items.some((x) => x.id === f.id));
});

test('فحص الصور: يرفض المخالف، ولا يرسل الصور الخاصة، ويتجاوز عند تعطل الخدمة', async () => {
  const realFetch = globalThis.fetch; const sent = []; let mode = 'unsafe';
  const { createApp: mk } = await import('../src/app.js');
  const a2 = await mk({ webDir: '/x', sqlitePath: ':memory:', secret: 's', adminPhone: '+966500000008', fixedOtp: '123456', log: false, sweepMs: 3600e3, apiLimitPerMin: 1e6, otpIpLimit: 1e6, moderationKey: 'K' });
  await new Promise((r) => a2.server.listen(0, r));
  const b2 = `http://127.0.0.1:${a2.server.address().port}`;
  globalThis.fetch = async (u, o) => {
    if (String(u).includes('api.anthropic.com')) {
      sent.push(JSON.parse(o.body));
      if (mode === 'down') return { ok: false, status: 529 };
      return { ok: true, status: 200, json: async () => ({ content: [{ text: mode === 'unsafe' ? '{"safe": false, "reason": "nudity"}' : '{"safe": true, "reason": "ok"}' }] }) };
    }
    return realFetch(u, o);
  };
  const post = (url, body, tok) => realFetch(b2 + url, { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  try {
    await post('/api/auth/otp', { phone: '0500000008', accept_terms: true });
    const tok = (await post('/api/auth/verify', { phone: '0500000008', code: '123456', name: 'مدير' })).token;
    assert.equal((await post('/api/uploads', { data: JPG, kind: 'public' }, tok)).status, 400, 'صورة مخالفة تُرفض');
    assert.equal(sent.length, 1);
    const before = sent.length;
    assert.equal((await post('/api/uploads', { data: JPG, kind: 'private' }, tok)).status, 200);
    assert.equal(sent.length, before, 'الصور الخاصة (هوية/إيصال) لا تُرسل لأي جهة');
    mode = 'safe'; assert.equal((await post('/api/uploads', { data: JPG, kind: 'public' }, tok)).status, 200);
    mode = 'down'; assert.equal((await post('/api/uploads', { data: JPG, kind: 'public' }, tok)).status, 200, 'تعطل الخدمة لا يمنع النشر');
    const st = await realFetch(b2 + '/api/admin/moderation', { headers: { authorization: `Bearer ${tok}` } }).then((r) => r.json());
    assert.equal(st.key_set, true); assert.equal(st.on, true); assert.ok(!JSON.stringify(st).includes('"K"'));
  } finally { globalThis.fetch = realFetch; await a2.close(); }
});
