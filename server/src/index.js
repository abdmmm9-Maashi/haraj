import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { normPhone } from './util.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = process.env;
const prod = env.NODE_ENV === 'production';
if (prod) {
  const miss = [];
  if (!env.APP_SECRET) miss.push('APP_SECRET (سرّ التوقيع)');
  if (!env.DATABASE_URL && env.ALLOW_SQLITE !== '1') miss.push('DATABASE_URL (قاعدة Postgres دائمة)');
  if (!env.ADMIN_PHONE) miss.push('ADMIN_PHONE (جوال المشرف العام)');
  if (!(env.SMS_PROVIDER === 'authentica' && env.AUTHENTICA_API_KEY) && !env.SMS_WEBHOOK_URL) miss.push('مزود الرسائل: SMS_PROVIDER=authentica مع AUTHENTICA_API_KEY (أو SMS_WEBHOOK_URL مع SMS_PROVIDER=http)');
  if (miss.length) { console.error('أكمل الإعدادات التالية:\n - ' + miss.join('\n - ')); process.exit(1); }
}
const cfg = {
  rootDir, webDir: path.join(rootDir, 'web'),
  databaseUrl: env.DATABASE_URL || '', sqlitePath: env.SQLITE_PATH || path.join(rootDir, 'data/haraj.db'),
  secret: env.APP_SECRET || crypto.randomBytes(32).toString('hex'),
  adminPhone: env.ADMIN_PHONE ? normPhone(env.ADMIN_PHONE) : null,
  smsProvider: env.SMS_PROVIDER || 'console', smsWebhookUrl: env.SMS_WEBHOOK_URL || '', smsWebhookToken: env.SMS_WEBHOOK_TOKEN || '',
  moderationKey: env.ANTHROPIC_API_KEY || '', moderationModel: env.MODERATION_MODEL || '', authenticaKey: env.AUTHENTICA_API_KEY || '', authenticaTemplate: env.AUTHENTICA_TEMPLATE_ID || '',
  moyasarSecret: env.MOYASAR_SECRET_KEY || '', moyasarPublishable: env.MOYASAR_PUBLISHABLE_KEY || '',
  moyasarJs: env.MOYASAR_JS || 'https://cdn.moyasar.com/mpf/1.14.0/moyasar.js', moyasarCss: env.MOYASAR_CSS || 'https://cdn.moyasar.com/mpf/1.14.0/moyasar.css',
  payMode: env.PAY_MODE || (env.MOYASAR_SECRET_KEY && env.MOYASAR_PUBLISHABLE_KEY ? 'moyasar' : prod ? 'manual' : 'sim'),
  showOtp: !prod && env.SHOW_OTP === '1',
  trustProxy: env.TRUST_PROXY !== '0', sweepMs: 1000, apiLimitPerMin: Number(env.API_LIMIT_PER_MIN ?? 3000), log: true,
};
const app = await createApp(cfg);
const port = Number(env.PORT || 3000);
app.server.listen(port, () => console.log(`Used يعمل على المنفذ ${port} (${app.db.kind})`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => app.close().then(() => process.exit(0)));
