import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

async function boot(extra) {
  const app = await createApp({ webDir: '/x', sqlitePath: ':memory:', secret: 's', adminPhone: '+966500000001', fixedOtp: '123456', log: false, sweepMs: 3600e3, apiLimitPerMin: 1e6, trustProxy: true, ...extra });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (m, p, b, t, opt = {}) => {
    const r = await fetch(base + p, { method: m, redirect: 'manual', headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined });
    return { http: r.status, location: r.headers.get('location'), ...(await r.json().catch(() => ({}))) };
  };
  const login = async (ph) => { await call('POST', '/api/auth/otp', { phone: ph, accept_terms: true }); return (await call('POST', '/api/auth/verify', { phone: ph, code: '123456', name: 'مستخدم' })).token; };
  return { app, call, login };
}

test('الدفع التجريبي: يضيف الرصيد مرة واحدة فقط', async () => {
  const { app, call, login } = await boot({ payMode: 'sim' });
  const t = await login('+966511111111'), t2 = await login('+966511111112');
  assert.equal((await call('GET', '/api/pay/config')).mode, 'sim');
  assert.equal((await call('POST', '/api/pay/topup', { amount: 5 }, t)).http, 400);
  const p = await call('POST', '/api/pay/topup', { amount: 100 }, t);
  assert.equal(p.amount_halalas, 10000);
  assert.equal((await call('POST', `/api/pay/sim/${p.payment_id}/confirm`, {}, t2)).http, 404); // ليس صاحبها
  assert.equal((await call('POST', `/api/pay/sim/${p.payment_id}/confirm`, {}, t)).balance, 100);
  assert.equal((await call('POST', `/api/pay/sim/${p.payment_id}/confirm`, {}, t)).http, 400); // لا تكرار
  assert.equal((await call('GET', '/api/wallet', null, t)).balance, 100);
  await app.close();
});

test('الوضع اليدوي: الدفع الإلكتروني مغلق', async () => {
  const { app, call, login } = await boot({ payMode: 'manual' });
  const t = await login('+966511111111');
  assert.equal((await call('GET', '/api/pay/config')).mode, 'manual');
  assert.equal((await call('POST', '/api/pay/topup', { amount: 100 }, t)).http, 400);
  assert.equal((await call('POST', '/api/pay/sim/x/confirm', {}, t)).http, 403);
  await app.close();
});

test('مُيسر: التحقق من الخادم، المبلغ، وعدم تكرار نفس الدفعة', async () => {
  const seen = []; let reply = { status: 'paid', amount: 5000, currency: 'SAR' };
  const moyasarFetch = async (url, opt) => { seen.push([url, opt.headers.authorization]); return { ok: true, json: async () => reply }; };
  const { app, call, login } = await boot({ payMode: 'moyasar', moyasarSecret: 'sk_test_abc', moyasarPublishable: 'pk_test_abc', moyasarFetch });
  const t = await login('+966511111111');
  const c = await call('GET', '/api/pay/config'); assert.equal(c.mode, 'moyasar'); assert.equal(c.publishable_key, 'pk_test_abc'); assert.ok(!JSON.stringify(c).includes('sk_test'));
  const p = await call('POST', '/api/pay/topup', { amount: 50 }, t);
  assert.match(p.callback_url, /\/api\/pay\/callback\?pid=/);
  // مبلغ غير مطابق
  reply = { status: 'paid', amount: 100, currency: 'SAR' };
  assert.match((await call('GET', `/api/pay/callback?pid=${p.payment_id}&id=pay-0001-aaaa`)).location, /fail/);
  assert.equal((await call('GET', '/api/wallet', null, t)).balance, 0);
  // حالة فاشلة
  reply = { status: 'failed', amount: 5000, currency: 'SAR' };
  assert.match((await call('GET', `/api/pay/callback?pid=${p.payment_id}&id=pay-0001-aaaa`)).location, /fail/);
  // نجاح
  reply = { status: 'paid', amount: 5000, currency: 'SAR' };
  assert.match((await call('GET', `/api/pay/callback?pid=${p.payment_id}&id=pay-0001-aaaa`)).location, /pay=ok/);
  assert.equal((await call('GET', '/api/wallet', null, t)).balance, 50);
  assert.equal(seen[0][0], 'https://api.moyasar.com/v1/payments/pay-0001-aaaa');
  assert.equal(seen[0][1], 'Basic ' + Buffer.from('sk_test_abc:').toString('base64'));
  // إعادة نفس الرابط لا تضيف مرة ثانية
  await call('GET', `/api/pay/callback?pid=${p.payment_id}&id=pay-0001-aaaa`);
  assert.equal((await call('GET', '/api/wallet', null, t)).balance, 50);
  // استخدام نفس دفعة مُيسر لعملية ثانية مرفوض
  const p2 = await call('POST', '/api/pay/topup', { amount: 50 }, t);
  assert.match((await call('GET', `/api/pay/callback?pid=${p2.payment_id}&id=pay-0001-aaaa`)).location, /fail/);
  assert.equal((await call('GET', '/api/wallet', null, t)).balance, 50);
  // معرف عملية غير صالح
  assert.match((await call('GET', `/api/pay/callback?pid=${p2.payment_id}&id=../x`)).location, /fail/);
  await app.close();
});
