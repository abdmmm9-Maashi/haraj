import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

test('البوتات: تزايد وتفوز وتدفع وتستلم، ثم تُحذف بنظافة', async () => {
  const app = await createApp({ webDir: '/x', sqlitePath: ':memory:', secret: 's', adminPhone: '+966500000001', fixedOtp: '123456', log: false, sweepMs: 3600e3, botMs: 3600e3, botFast: true, apiLimitPerMin: 1e6, trustProxy: true });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (m, p, b, t) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { http: r.status, ...(await r.json().catch(() => ({}))) }; };
  const ok = async (...a) => { const r = await call(...a); assert.ok(r.http < 300, `${a[1]} ${r.error}`); return r; };
  const login = async (ph, n = 'مستخدم') => { await call('POST', '/api/auth/otp', { phone: ph, accept_terms: true }); const r = await call('POST', '/api/auth/verify', { phone: ph, code: '123456', name: n }); return { token: r.token, id: r.user.id }; };
  const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]).toString('base64');
  const admin = await login('+966500000001'); await ok('POST', '/api/admin/staff', { phone: '0500000002', name: 'دعم', role: 'support' }, admin.token); await ok('POST', '/api/admin/staff', { phone: '0500000003', name: 'مالي', role: 'finance' }, admin.token);
  const support = await login('+966500000002'), finance = await login('+966500000003'), seller = await login('+966511111111', 'البائع');
  await ok('POST', '/api/me/location', { lat: 18.31, lng: 42.73 }, seller.token);
  const photo = (await ok('POST', '/api/uploads', { data: JPG, kind: 'private' }, seller.token)).url;
  const pv = await ok('POST', '/api/contract/preview', { kind: 'seller', id_number: '1000000001' }, seller.token);
  await ok('POST', '/api/contract/otp', {}, seller.token);
  await ok('POST', '/api/verifications', { kind: 'seller', id_number: '1000000001', id_photo: photo, agree: true, contract_hash: pv.hash, code: '123456' }, seller.token);
  const v = (await ok('GET', '/api/staff/verifications', null, support.token)).items[0];
  await ok('POST', `/api/staff/verifications/${v.id}/decide`, { approve: true }, support.token);
  await ok('PATCH', '/api/me', { iban: 'SA' + '0'.repeat(22) }, seller.token);
  const aid = (await ok('POST', '/api/auctions', { title: 'مزاد لتجربة البوتات', description: 'وصف طويل للمزاد التجريبي', category_id: 'other', start_price: 100, duration_min: 5, photos: [(await ok('POST', '/api/uploads', { data: JPG }, seller.token)).url] }, seller.token)).id;

  await app.botTick(); // البوتات مغلقة افتراضياً
  assert.equal((await ok('GET', `/api/auctions/${aid}`, null, seller.token)).bids_count, 0);
  assert.equal((await ok('GET', '/api/admin/bots', null, admin.token)).enabled, false);
  assert.equal((await call('POST', '/api/admin/bots', { enabled: true }, support.token)).http, 403);
  await ok('POST', '/api/admin/bots', { enabled: true }, admin.token);
  for (let i = 0; i < 4; i++) { await app.botTick(); }
  const d = await ok('GET', `/api/auctions/${aid}`, null, seller.token);
  assert.ok(d.bids_count >= 3, 'عدة مزايدات من البوتات'); assert.ok(d.price > 100);
  assert.ok(d.bids.every((b) => b.label.includes('(تجريبي)')), 'البوتات موسومة بتجريبي'); assert.equal(new Set(d.bids.map((b) => b.label)).size > 1, true);
  const prices = d.bids.map((b) => b.amount); assert.equal(new Set(prices).size, prices.length, 'لا تكرار في المبالغ');
  assert.equal((await ok('GET', '/api/admin/bots', null, admin.token)).count, 10);
  assert.equal((await ok('POST', '/api/admin/bots', { count: 4 }, admin.token)).target, 4);

  await app.db.run('UPDATE auctions SET end_at=? WHERE id=?', [Date.now() - 1, aid]); await app.closeExpired();
  const sold = await ok('GET', `/api/auctions/${aid}`, null, seller.token); assert.equal(sold.status, 'sold');
  await app.botTick();
  const o = (await ok('GET', '/api/finance/orders?status=payment_review', null, finance.token)).items;
  assert.equal(o.length, 1);
  await ok('POST', `/api/finance/orders/${o[0].id}/payment`, { approve: true }, finance.token);
  await ok('POST', `/api/orders/${o[0].id}/ship`, { carrier: 'سمسا', waybill: '12345', eta: 'غداً' }, seller.token);
  await app.botTick();
  assert.equal((await ok('GET', `/api/orders/${o[0].id}`, null, seller.token)).status, 'received');

  // حذف البوتات: لا بقايا، والطلب يُلغى
  await ok('POST', '/api/admin/bots/delete', {}, admin.token);
  assert.equal((await ok('GET', '/api/admin/bots', null, admin.token)).count, 0);
  assert.equal((await ok('GET', `/api/orders/${o[0].id}`, null, seller.token)).status, 'cancelled');
  assert.equal((await app.db.get('SELECT COUNT(*) AS n FROM bids')).n, 0);
  // مزاد مفتوح عليه بوتات ثم حذفها: يعود السعر للبداية
  const a2 = (await ok('POST', '/api/auctions', { title: 'مزاد ثاني للتجربة', description: 'وصف طويل للمزاد الثاني', category_id: 'other', start_price: 100, duration_min: 5, photos: [(await ok('POST', '/api/uploads', { data: JPG }, seller.token)).url] }, seller.token)).id;
  await ok('POST', '/api/admin/bots', { enabled: true }, admin.token); await app.botTick();
  assert.ok((await ok('GET', `/api/auctions/${a2}`, null, seller.token)).bids_count >= 1);
  await ok('POST', '/api/admin/bots/delete', {}, admin.token);
  const r = await ok('GET', `/api/auctions/${a2}`, null, seller.token); assert.equal(r.bids_count, 0); assert.equal(r.price, 100); assert.equal(r.is_top, false);
  await app.close();
});
