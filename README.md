# حراج — نسخة النشر

تطبيق Node.js (خادم + واجهة ويب) يحتاج استضافة تدعم خادماً دائماً وقاعدة PostgreSQL.

## Railway (الخيار الموصى به)
- Root Directory: جذر المستودع.
- Start Command: `npm start`
- Healthcheck Path: `/api/health`
- أضف PostgreSQL ثم اربط `DATABASE_URL`.
- المتغيرات المطلوبة للإنتاج: `NODE_ENV=production`، `APP_SECRET`، `ADMIN_PHONE`، `SMS_PROVIDER=http`، `SMS_WEBHOOK_URL`، واختياريًا `MOYASAR_PUBLISHABLE_KEY` و`MOYASAR_SECRET_KEY`.
- للتجربة السريعة بدون مزوّد SMS: `NODE_ENV=development` و`SHOW_OTP=1` (يظهر رمز الدخول في الواجهة؛ لا تستخدمه في الإنتاج العام).

## Replit
يعمل أيضاً على Replit، لكن حساب Replit الحالي لديه اشتراك متوقف/رصيد منتهٍ، لذلك Railway أنسب للنشر الدائم.
