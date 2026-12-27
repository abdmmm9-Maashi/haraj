// Used — واجهة الجوال (Vanilla JS، RTL). المسارات بالـhash.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
const dev = localStorage.dev || (localStorage.dev = crypto.randomUUID());
let token = localStorage.token || '', me = null, cfg = null, skew = 0, timers = [], sse = null;
const money = (n) => `${Number(n).toLocaleString('en-US')} ر.س`;
const when = (t) => (t ? new Date(t).toLocaleString('ar-SA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Riyadh' }) : '—');
const day = (t) => (t ? new Date(t).toLocaleDateString('ar-SA', { dateStyle: 'medium', timeZone: 'Asia/Riyadh' }) : '—');
const isStaff = () => ['admin', 'finance', 'support'].includes(me?.role);

async function api(method, path, body) {
  const r = await fetch('/api' + path, { method, headers: { 'content-type': 'application/json', 'x-device': dev, ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && token && !path.startsWith('/auth')) { logout(); throw new Error('انتهت الجلسة'); }
  if (!r.ok) throw new Error(j.error || 'حدث خطأ');
  return j;
}
function toast(t) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 3500); }
const run = async (fn, btn) => { try { if (btn) btn.disabled = true; await fn(); } catch (e) { toast(e.message); } finally { if (btn) btn.disabled = false; } };
const every = (fn, ms) => { timers.push(setInterval(() => fn().catch?.(() => {}), ms)); };
function modal(html) {
  const m = document.createElement('div'); m.className = 'modal'; m.innerHTML = `<div>${html}</div>`;
  m.addEventListener('click', (e) => { if (e.target === m) m.remove(); });
  document.body.appendChild(m); return m;
}
// ---- تنبيه صوتي واهتزاز ----
function beep() { try { const c = new (window.AudioContext || window.webkitAudioContext)(); [660, 880].forEach((f, i) => { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = f; o.connect(g); g.connect(c.destination); g.gain.setValueAtTime(0.2, c.currentTime + i * 0.18); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + i * 0.18 + 0.16); o.start(c.currentTime + i * 0.18); o.stop(c.currentTime + i * 0.18 + 0.17); }); } catch {} try { navigator.vibrate?.([200, 100, 200]); } catch {} }
// ---- الصور ----
function pickImage(kind = 'public') {
  return new Promise((resolve, reject) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*';
    i.onchange = async () => {
      const f = i.files[0]; if (!f) return reject(new Error('لم تُختر صورة'));
      try {
        const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('صورة غير صالحة')); im.src = URL.createObjectURL(f); });
        const k = Math.min(1, 1280 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const data = c.toDataURL('image/jpeg', 0.82).split(',')[1];
        resolve((await api('POST', '/uploads', { data, kind })).url);
      } catch (e) { reject(e); }
    };
    i.click();
  });
}
// الصور الخاصة تحتاج ترويسة الدخول: نجلبها كـ blob
async function hydrate(root = view) {
  for (const img of root.querySelectorAll('img[data-priv]')) {
    try { const r = await fetch(img.dataset.priv, { headers: { authorization: 'Bearer ' + token } }); if (r.ok) img.src = URL.createObjectURL(await r.blob()); } catch {}
  }
}
const privImg = (u, st = 'max-width:100%;border-radius:12px;margin-top:6px') => (u ? `<img data-priv="${esc(u)}" style="${st}" alt="">` : '');

// ---- المؤقت الحي (يحدّث كل عنصر data-end) ----
setInterval(() => {
  const t = Date.now() + skew;
  document.querySelectorAll('[data-end]').forEach((el) => {
    const s = Math.max(0, Math.floor((Number(el.dataset.end) - t) / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    el.textContent = s <= 0 ? 'انتهى' : h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`;
    el.classList.toggle('low', s > 0 && s < 60);
  });
}, 500);

function logout() { localStorage.removeItem('token'); token = ''; me = null; sse?.close(); sse = null; location.hash = '#/'; render(); }

// ---- الشروط والعقد ----
let platformName = 'Used';
const logoHead = (name) => `<div style="text-align:center;margin-bottom:8px"><img src="/icons/logo.png" style="width:170px;max-width:60%;height:auto" alt=""><div style="font-weight:800;font-size:20px;margin-top:2px">${esc(name)}</div></div>`;
const stampHtml = (c) => { const t = new Date(c.signed_at + 3 * 3600e3).toISOString(); return `<div class="cstamp"><b>${esc(c.company)}</b><span>عقد رقم</span><span dir="ltr" style="white-space:nowrap;font-weight:800">${esc(c.no)}</span><span dir="ltr">${t.slice(0, 10)}</span><span dir="ltr">${t.slice(11, 16)}</span></div>`; };
const termsHtml = (secs) => secs.map((x) => `<h4 style="margin:12px 0 4px">${esc(x.title)}</h4>${x.items.map((i) => `<p style="margin:4px 0">• ${esc(i)}</p>`).join('')}`).join('');
// صندوق قراءة: لا يُفعَّل مربع الموافقة إلا بعد الوصول لنهاية النص
function bindReader(root, onRead) {
  const box = $('.rd', root), cb = $('.agree', root), hint = $('.rdh', root);
  const check = () => { if (box.scrollTop + box.clientHeight >= box.scrollHeight - 12) { cb.disabled = false; hint.textContent = '✔ تمت القراءة — ضع علامة الموافقة'; } };
  box.addEventListener('scroll', check); setTimeout(check, 150);
  cb.onchange = () => onRead(cb.checked);
}
const readerBox = (inner, label) => `<div class="rd" style="max-height:46vh;overflow:auto;border:1px solid var(--line);border-radius:12px;padding:10px;background:#fcfaf3;line-height:1.7;font-size:14px">${inner}</div>
  <div class="mut rdh" style="margin:6px 0">اقرأ حتى النهاية لتفعيل الموافقة ⬇️</div><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" class="agree" disabled style="width:auto;margin:0"> ${label}</label>`;
async function showContract(id) {
  const c = await api('GET', `/contracts/${id}`);
  const m = modal(`<div class="contract">${logoHead(c.company)}<h3 style="text-align:center;margin:4px 0 10px">عقد رقم ${esc(c.no)}</h3><div style="white-space:pre-wrap;line-height:1.8;font-size:14px">${esc(c.text)}</div>
    <div style="display:flex;justify-content:flex-start;margin:18px 12px 46px">${stampHtml(c)}</div><div class="mut" style="font-size:10px;direction:ltr;text-align:left;word-break:break-all;overflow-wrap:anywhere;padding:0 6px;line-height:1.5">SHA-256: ${esc(c.text_hash)}</div>
    ${c.status !== 'active' ? `<div class="err" style="margin-top:8px">حالة العقد: ${{ suspended: 'موقوف', deleted: 'محذوف' }[c.status]}</div>` : ''}
    ${c.events.length ? `<div style="margin-top:10px;font-size:13px"><b>سجل التعديلات</b>${c.events.map((e) => `<div class="mut">• ${{ edit: 'تعديل', suspend: 'إيقاف', activate: 'تفعيل', delete: 'حذف' }[e.action] || e.action} · ${when(e.created_at)} — ${esc(e.detail)}</div>`).join('')}</div>` : ''}</div>
    <div class="row noprint" style="margin-top:10px"><button class="btn sm" id="pr">🖨️ طباعة / حفظ PDF</button><button class="btn sm line" id="cl2">إغلاق</button></div>`);
  $('#pr', m).onclick = () => window.print(); $('#cl2', m).onclick = () => m.remove();
}
async function verifyWizard(kind) {
  const label = kind === 'seller' ? 'البائع' : 'المزايد'; let photo = null, pv = null;
  const m = modal('<div id="wz"></div>'), W = $('#wz', m);
  const step1 = () => {
    W.innerHTML = `<h3>توثيق حساب ${label}</h3><p class="mut">بياناتك: ${esc(me.name)} — ${esc(me.phone)}</p><label>رقم الهوية الوطنية / الإقامة</label><input id="wid" inputmode="numeric" maxlength="10" dir="ltr">
      <label>صورة الهوية</label><div id="wph"></div><button class="btn block" id="n1" style="margin-top:10px">التالي: عرض العقد</button><div class="err" id="e"></div>`;
    const paint = () => { $('#wph').innerHTML = photo ? `<img data-priv="${photo}" style="width:76px;height:76px;border-radius:12px;object-fit:cover" alt="">` : '<div class="pp add" id="wpa">📷</div>'; hydrate($('#wph')); $('#wpa') && ($('#wpa').onclick = () => run(async () => { photo = await pickImage('private'); paint(); })); };
    paint();
    $('#n1').onclick = () => run(async () => {
      if (!photo) throw new Error('أرفق صورة الهوية');
      pv = await api('POST', '/contract/preview', { kind, id_number: $('#wid').value }); idn = $('#wid').value; step2();
    }, $('#n1'));
  };
  let idn = '';
  const step2 = () => {
    W.innerHTML = `<h3 style="text-align:center">عقد الاستخدام</h3>${readerBox(`${logoHead(platformName)}<div style="white-space:pre-wrap">${esc(pv.text)}</div>`, 'قرأت العقد وفهمته وأوافق على جميع بنوده المالية وشروطه')}
      <button class="btn gold block" id="n2" style="margin-top:10px" disabled>إرسال رمز التوقيع إلى جوالي</button><div class="err" id="e"></div>`;
    bindReader(W, (v) => { $('#n2').disabled = !v; });
    $('#n2').onclick = () => run(async () => { const r = await api('POST', '/contract/otp'); step3(r.dev_code); }, $('#n2'));
  };
  const step3 = (dev) => {
    W.innerHTML = `<h3>توقيع العقد</h3><p class="mut">أرسلنا رمز التوقيع إلى ${esc(me.phone)}. إدخاله يُعد توقيعاً إلكترونياً على العقد.</p>${dev ? `<p class="mut">رمز التجربة: <b>${dev}</b></p>` : ''}
      <input id="wc" inputmode="numeric" maxlength="6" placeholder="------" style="text-align:center;letter-spacing:4px"><button class="btn block" id="n3" style="margin-top:8px">توقيع وإرسال للتوثيق</button><div class="err" id="e"></div>`;
    $('#n3').onclick = () => run(async () => {
      await api('POST', '/verifications', { kind, id_number: idn, id_photo: photo, agree: true, contract_hash: pv.hash, code: $('#wc').value });
      m.remove(); toast('وُقّع العقد وأُرسل طلبك للتوثيق ✔'); profile();
    }, $('#n3'));
  };
  step1();
}

// ---- الدخول ----
function loginView() {
  $('#nav').innerHTML = ''; $('#bell').hidden = true;
  view.innerHTML = `
    <div style="text-align:center;background:#fff;border-radius:var(--r);padding:10px 0 4px;margin-bottom:10px"><img src="/icons/logo.png" alt="Used" style="width:220px;max-width:70%;height:auto"></div>
    <div class="hero"><h1>Used<br>اعرض ما لا تحتاجه بمزاد مباشر</h1><p>جديد ومستعمل داخل مدينتك. زايد، اربح، واستلم بحماية المنصة.</p></div>
    <div class="card" id="lf"><label>رقم الجوال</label><input id="ph" type="tel" inputmode="numeric" placeholder="05xxxxxxxx" autocomplete="tel">
      <button class="btn block" id="go">إرسال رمز التحقق</button><div class="err" id="e"></div></div>
    <p style="text-align:center"><a class="btn line sm" href="#/">👀 تصفح المزادات بدون تسجيل</a></p><p class="mut" style="text-align:center">التسجيل الجديد يتطلب قراءة <a href="#" id="tl" style="color:var(--g)">الشروط</a> والموافقة عليها · <a href="/privacy.html" style="color:var(--g)">الخصوصية</a></p>`;
  const codeStep = (phone, r) => {
    $('#lf').innerHTML = `<label>رمز التحقق المرسل لجوالك</label><input id="cd" inputmode="numeric" maxlength="6" placeholder="------">${r.new_user ? '<label>اسمك الكامل (كما في الهوية)</label><input id="nm" placeholder="الاسم الكامل">' : ''}${r.dev_code ? `<p class="mut">رمز التجربة: <b>${r.dev_code}</b></p>` : ''}<button class="btn block" id="ok">دخول</button><div class="err" id="e"></div>`;
    $('#ok').onclick = () => run(async () => {
      const v = await api('POST', '/auth/verify', { phone, code: $('#cd').value, name: $('#nm')?.value });
      token = v.token; localStorage.token = token; me = v.user; location.hash = '#/'; await boot(); render();
    }, $('#ok'));
  };
  const termsStep = async (phone) => {
    const t = await api('GET', '/terms'); platformName = t.company;
    $('#lf').innerHTML = `${logoHead(t.company)}<h3 style="text-align:center">شروط استخدام المنصة</h3>${readerBox(termsHtml(t.sections), 'قرأت الشروط وأوافق عليها (الاشتراك والمزايدة والعربون وغيرها)')}
      <button class="btn block" id="tok" style="margin-top:10px" disabled>موافق ومتابعة</button><div class="err" id="e"></div>`;
    bindReader($('#lf'), (v) => { $('#tok').disabled = !v; });
    $('#tok').onclick = () => run(async () => { const r = await api('POST', '/auth/otp', { phone, accept_terms: true }); codeStep(phone, r); }, $('#tok'));
  };
  $('#go').onclick = () => run(async () => {
    const phone = $('#ph').value;
    const r = await api('POST', '/auth/otp', { phone });
    if (r.need_terms) return termsStep(phone);
    codeStep(phone, r);
  }, $('#go'));
  $('#tl').onclick = (e) => { e.preventDefault(); run(async () => { const t = await api('GET', '/terms'); const m = modal(`${logoHead(t.company)}${termsHtml(t.sections)}<button class="btn block" id="x" style="margin-top:10px">إغلاق</button>`); $('#x', m).onclick = () => m.remove(); }); };
}

// ---- تصفح الزوار قبل تسجيل الدخول ----
function guestBar() {
  $('#nav').innerHTML = ''; $('#bell').hidden = true;
  return `<div class="card" style="display:flex;gap:10px;align-items:center;justify-content:space-between"><div><b>سجّل دخولك للمزايدة والبيع</b><div class="mut">التصفح مفتوح للجميع</div></div><a class="btn gold sm" href="#/login">تسجيل الدخول</a></div>`;
}
async function guestRoute() {
  const h = (location.hash || '#/').replace(/^#/, ''), [pathname] = h.split('?');
  if (pathname === '/login') return loginView();
  if (!cfg) cfg = await api('GET', '/config').catch(() => null);
  let m;
  try {
    if ((m = pathname.match(/^\/a\/([\w-]+)$/))) return await guestAuction(m[1]);
    return await guestHome();
  } catch (e) { view.innerHTML = `${guestBar()}<div class="card err">${esc(e.message)}</div>`; }
}
let guestZone = '';
async function guestHome() {
  const d = await api('GET', `/public/auctions?zone=${encodeURIComponent(guestZone)}`);
  view.innerHTML = `<div style="text-align:center;background:#fff;border-radius:var(--r);padding:10px 0 4px;margin-bottom:10px"><img src="/icons/logo.png" alt="Used" style="width:200px;max-width:65%;height:auto"></div>
    ${guestBar()}<div class="hero"><h1>مزادات مباشرة الآن</h1><p>جديد ومستعمل. زايد، اربح، واستلم بحماية المنصة.</p></div>
    <div class="card"><label>المدينة</label><select id="gz"><option value="">كل المدن</option>${(cfg?.zones || []).map((z) => `<option value="${z.id}" ${z.id === guestZone ? 'selected' : ''}>${esc(z.name)}</option>`).join('')}</select></div>
    ${d.items.length ? `<div class="grid">${d.items.map(acard).join('')}</div>` : '<div class="empty">لا توجد مزادات الآن في هذه المدينة.</div>'}`;
  $('#gz').onchange = (e) => { guestZone = e.target.value; guestHome(); };
}
async function guestAuction(id) {
  const a = await api('GET', `/public/auctions/${id}`); skew = a.server_now - Date.now();
  const fx = a.kind === 'fixed';
  view.innerHTML = `<a href="#/" class="mut">→ رجوع للمزادات</a>${guestBar()}
    <div class="card"><div class="gal">${a.photos.map((p) => `<img src="${esc(p)}" alt="">`).join('')}</div>
    <h2 style="margin:8px 0">${esc(a.title)}</h2>
    <span class="pill">${fx ? '🏷️ عرض بيع' : '🔨 مزاد'}</span> <span class="pill">${a.condition === 'new' ? 'جديد' : 'مستعمل'}</span> <span class="pill">${esc(a.category_name || '')}</span> <span class="pill">📍 ${esc(a.zone_name)}</span>
    <p style="white-space:pre-wrap">${esc(a.description)}</p>
    <div class="kv"><span>البائع</span><b>${esc(a.seller_name)}</b></div><div class="kv"><span>تقييم البائع</span><span>${ratingLine(a.seller_rating)}</span></div>
    <div class="kv"><span>الشحن</span><b>${shipDetail(a)}</b></div>${fx ? '' : `<div class="kv"><span>سعر البداية</span><b>${money(a.start_price)}</b></div>`}</div>
    <div class="card"><div class="row"><div><div class="mut">${fx ? 'السعر' : a.bids_count ? 'السعر الحالي' : 'يبدأ من'}</div><div class="big">${priceHtml(a)}</div></div>
      <div style="text-align:left">${a.is_open ? (fx ? '<span class="live" style="position:static;display:inline-flex"><i class="lamp"></i>متاح للشراء</span>' : `<span class="live" style="position:static;display:inline-flex;margin-bottom:6px"><i class="lamp"></i>مفتوح الآن</span><br><span class="timer" data-end="${a.end_at}"></span>`) : '<span class="mut">انتهى</span>'}</div></div>
      ${a.is_open ? `<a class="btn gold block" style="margin-top:10px" href="#/login">${fx ? 'سجّل الدخول للشراء' : 'سجّل الدخول للمزايدة'}</a>` : ''}</div>
    ${fx ? '' : `<div class="card"><h3 style="margin-bottom:6px">المزايدات</h3>${a.bids.length ? a.bids.map((b) => `<div class="bidrow ${b.rank === 1 ? 'lead' : ''}"><span>${b.rank === 1 ? '🏆 ' : ''}${esc(b.label)}</span><b>${money(b.amount)}</b></div>`).join('') : '<div class="mut">لا توجد مزايدات بعد.</div>'}</div>`}`;
}

// ---- بطاقة مزاد ----
const shipLine = (a) => (a.ship_mode === 'free' ? '🚚 شحن مجاني' : a.ship_mode === 'paid' ? `🚚 شحن ${money(a.ship_fee)}` : a.ship_mode === 'none' ? '💳 منتج رقمي' : '');
const priceHtml = (a) => (a.kind === 'fixed' && a.list_price && a.list_price > (a.final_price || a.price)
  ? `<s style="color:#888;font-size:.78em;font-weight:500">${money(a.list_price)}</s><br><span style="color:#d00;font-weight:800">${money(a.final_price || a.price)}</span>` : money(a.final_price || a.price));
const shipDetail = (a) => (a.ship_mode === 'free' ? 'مجاني (على البائع)' : a.ship_mode === 'paid' ? `${money(a.ship_fee)} على المشتري${a.carrier_name ? ' — ' + esc(a.carrier_name) : ''}${a.carrier_phone ? ' — ' + esc(a.carrier_phone) : ''}${a.ship_days ? ` — خلال ${a.ship_days} أيام` : ''}` : a.ship_mode === 'none' ? 'منتج رقمي — يُسلَّم عبر الرسائل' : (a.shipping_by === 'seller' ? 'على البائع' : 'على المشتري'));
function acard(a) {
  const fx = a.kind === 'fixed';
  const live = a.is_open ? `<span class="live"><i class="lamp"></i>${fx ? 'متاح للشراء' : 'مفتوح الآن'}</span>` : a.status === 'sold' ? '<span class="sold">تم البيع</span>' : '<span class="sold" style="background:#777">انتهى</span>';
  const disc = fx && a.disc_type ? `<span style="display:inline-block;background:#d00;color:#fff;border-radius:6px;padding:1px 7px;font-size:11px;font-weight:700;margin-bottom:3px">خصم ${a.disc_type === 'pct' ? a.disc_value + '%' : money(a.disc_value)}</span>` : '';
  const cond = a.condition === 'new' ? 'جديد' : 'مستعمل';
  return `<a class="ac ${a.is_open ? '' : 'closed'}" href="#/a/${a.id}"><div class="ph" style="background-image:url('${esc(a.photo || '')}')"></div>${live}
    <span class="tag">${fx ? '🏷️ عرض' : '🔨 مزاد'}</span>${a.scope === 'all' ? '<span class="tag" style="top:auto;bottom:70px">🇸🇦 كل المدن</span>' : ''}
    <div class="bd">${disc}<div class="t">${esc(a.title)}</div><div class="pr">${priceHtml(a)}</div>
    <div class="mt">${fx ? `<span>${shipLine(a) || cond}</span><span>${a.qty > 1 && a.is_open ? `<b style="color:#b45309">المتوفر ${a.qty_left}</b> · ` : ''}${cond} · ${esc(a.zone_name)}</span>` : `<span>${a.bids_count} مزايدة · ${cond}</span>${a.is_open ? `<span data-end="${a.end_at}"></span>` : `<span>${esc(a.zone_name)}</span>`}`}</div></div></a>`;
}
async function locate() {
  if (!navigator.geolocation) return toast('المتصفح لا يدعم تحديد الموقع');
  navigator.geolocation.getCurrentPosition((p) => run(async () => {
    const r = await api('POST', '/me/location', { lat: p.coords.latitude, lng: p.coords.longitude });
    me = await api('GET', '/me'); toast(r.zone ? `أنت داخل نطاق ${r.zone.name}` : 'موقعك خارج نطاق المدن المتاحة حالياً'); render();
  }), () => toast('فعّل إذن الموقع من إعدادات المتصفح'), { enableHighAccuracy: false, timeout: 15000 });
}
const zoneBar = () => (me.zone ? `<div class="mut" style="margin-bottom:10px">📍 أنت داخل نطاق <b>${esc(me.zone.name)}</b> — تظهر لك مزادات مدينتك فقط. <a href="#" id="relo" style="color:var(--g)">تحديث الموقع</a></div>` : '');

async function home() {
  const d = await api('GET', '/auctions?scope=home');
  view.innerHTML = `<div class="hero"><h1>مزادات مدينتك الآن</h1><p>اعرض ما لا تحتاجه، وزايد على ما تحتاجه.</p></div>${zoneBar()}
    ${d.need_location || !me.zone ? `<div class="card"><b>فعّل موقعك لتظهر لك مزادات مدينتك</b><p class="mut">لا نعرض موقعك الدقيق لأحد، نستخدمه فقط لمعرفة أنك داخل نطاق المدينة.</p><button class="btn block" id="loc">📍 تحديد موقعي</button></div>` : ''}
    ${d.items.length ? `<div class="grid">${d.items.map(acard).join('')}</div>` : !d.need_location && me.zone ? '<div class="empty">لا توجد مزادات الآن. كن أول من يعرض سلعة!</div>' : ''}
    ${d.items.length ? '<p style="text-align:center;margin-top:14px"><a class="btn line sm" href="#/past">🗂️ مزادات سابقة</a></p>' : ''}`;
  $('#loc') && ($('#loc').onclick = locate); $('#relo') && ($('#relo').onclick = (e) => { e.preventDefault(); locate(); });
  every(async () => { if (location.hash === '#/' || location.hash === '') { const n = await api('GET', '/auctions?scope=home'); if (JSON.stringify(n.items.map((x) => x.id + x.price + x.status)) !== JSON.stringify(d.items.map((x) => x.id + x.price + x.status))) render(); } }, 5000);
}
async function past() {
  const d = await api('GET', '/auctions?scope=past');
  view.innerHTML = `<h2 style="margin-bottom:10px">🗂️ المزادات السابقة</h2>${zoneBar()}${d.need_location ? '<div class="empty">فعّل موقعك من الرئيسية أولاً</div>' : d.items.length ? `<div class="grid">${d.items.map(acard).join('')}</div>` : '<div class="empty">لا توجد مزادات سابقة</div>'}`;
}

// ---- صفحة المزاد ----
async function auctionPage(id) {
  let a = await api('GET', `/auctions/${id}`); skew = a.server_now - Date.now();
  let sig = '';
  view.innerHTML = `<div class="card"><div class="gal">${a.photos.map((p) => `<img src="${esc(p)}" alt="">`).join('')}</div>
    <div class="row" style="margin-bottom:6px"><h2 style="flex:3">${esc(a.title)}</h2></div>
    <span class="pill">${a.kind === 'fixed' ? '🏷️ عرض بيع' : '🔨 مزاد'}</span> <span class="pill">${a.condition === 'new' ? 'جديد' : 'مستعمل'}</span> <span class="pill">${esc(a.category_name || '')}</span> <span class="pill">📍 ${esc(a.zone_name)}</span>
    <p style="white-space:pre-wrap">${esc(a.description)}</p>
    <div class="kv"><span>البائع</span><b>${esc(a.seller_name)}</b></div><div class="kv"><span>تقييم البائع</span><span>${ratingLine(a.seller_rating)}</span></div>
    <div class="kv"><span>الشحن</span><b>${shipDetail(a)}</b></div>
    ${a.kind === 'fixed' ? '' : `<div class="kv"><span>سعر البداية</span><b>${money(a.start_price)}</b></div>`}</div>
    <div class="card" id="live"></div><div class="card" id="act"></div><div class="card"><h3 style="margin-bottom:6px">المزايدات</h3><div id="bids"></div></div>
    <p style="text-align:center"><a href="#" id="rep" class="mut">🚩 الإبلاغ عن مزاد وهمي أو مخالف</a></p>`;
  const paintFixed = () => {
    $('#bids').parentElement.hidden = true; $('#rep') && 0;
    const sold = a.status === 'sold';
    $('#live').innerHTML = `<div class="mut">${sold ? 'نفدت الكمية — بيع بسعر' : 'السعر للقطعة'}</div><div class="big">${priceHtml(a)}</div>${a.qty > 1 ? `<div style="margin-top:6px"><span class="pill" style="background:#fef3c7;color:#92400e">المتوفر: ${a.qty_left} من ${a.qty}</span></div>` : ''}${a.disc_type ? `<span class="pill" style="background:#fee2e2;color:#b91c1c">خصم ${a.disc_type === 'pct' ? a.disc_value + '%' : money(a.disc_value)}</span>` : ''}${a.ship_mode === 'paid' ? `<div class="mut" style="margin-top:6px">+ شحن ${money(a.ship_fee)}</div>` : ''}`;
    let h;
    const mo = (a.my_orders || []).map((x) => `<a class="btn line sm" style="margin:4px 0;display:block" href="#/o/${x.id}">طلب × ${x.qty} — ${money(x.price)} (${ST[x.status] || x.status})</a>`).join('');
    if (a.is_seller) h = `<div class="mut">هذا عرضك.${a.qty > 1 ? ` بِيع ${a.qty - a.qty_left} من ${a.qty}.` : ''}</div>${a.status === 'open' ? `<button class="btn red sm" id="cx">${a.qty > a.qty_left ? 'إيقاف بقية الكمية' : 'إلغاء العرض'}</button>` : ''}${mo ? `<div style="margin-top:8px"><b>الطلبات:</b>${mo}</div>` : ''}`;
    else if (sold) h = `<div class="mut" style="text-align:center">${a.my_orders?.length ? '' : 'نفدت الكمية'}</div>${mo}`;
    else if (a.status !== 'open') h = '<div class="mut" style="text-align:center">هذا العرض غير متاح</div>';
    else if (me.bid_ban_until) h = `<div class="err" style="text-align:center">أنت موقوف حتى ${day(me.bid_ban_until)} بسبب عدم دفع طلب سابق.</div>`;
    else h = `${a.qty_left > 1 ? `<label>الكمية المطلوبة</label><input id="bq" type="number" inputmode="numeric" min="1" max="${a.qty_left}" value="1">` : ''}<button class="btn gold block" id="buy" style="margin-top:8px">اشترِ الآن</button><p class="mut" style="text-align:center">تدفع للمنصة أولاً، ويصل مبلغ البائع بعد استلامك السلعة.</p>${mo ? `<div><b>طلباتك السابقة:</b>${mo}</div>` : ''}`;
    if (h.includes('id="buy"') === false && mo && !a.is_seller && !sold) h += mo;
    $('#act').innerHTML = h;
    $('#cx') && ($('#cx').onclick = () => run(async () => { await api('POST', `/auctions/${id}/cancel`); location.hash = '#/my'; }));
    $('#buy') && ($('#buy').onclick = () => {
      const q = Math.max(1, Math.min(a.qty_left, Number($('#bq')?.value || 1)));
      const m = modal(`<h3>تأكيد الشراء</h3><p><b>${esc(a.title)}</b>${q > 1 ? ` × ${q}` : ''}</p><p>السعر: <b>${money(a.price * q)}</b><br>الشحن: <b>${shipDetail(a)}</b><br>المطلوب دفعه: <b>${money(a.price * q + (a.ship_mode === 'paid' ? a.ship_fee : 0))}</b></p>
        <p class="mut">بالموافقة تلتزم بدفع المبلغ للمنصة خلال المهلة، وعدم الدفع يعرّضك لمخالفة وإيقاف مؤقت.</p><div class="row"><button class="btn" id="yes">موافق وإتمام الطلب</button><button class="btn line" id="no">إلغاء</button></div>`);
      $('#no', m).onclick = () => m.remove();
      $('#yes', m).onclick = () => run(async () => { try { const r = await api('POST', `/auctions/${id}/buy`, { accept_shipping: true, qty: q }); m.remove(); toast('تم الطلب، أكمل الدفع'); location.hash = `#/o/${r.order_id}`; } catch (e) { m.remove(); toast(e.message); if (/توثيق/.test(e.message)) setTimeout(() => (location.hash = '#/profile'), 1200); } }, $('#yes', m));
    });
  };
  const paint = () => {
    if (a.kind === 'fixed') return paintFixed();
    const open = a.is_open;
    $('#live').innerHTML = `<div class="row"><div><div class="mut">${a.bids_count ? 'السعر الحالي' : 'يبدأ من'}</div><div class="big">${money(a.price)}</div></div>
      <div style="text-align:left">${open ? `<span class="live" style="position:static;display:inline-flex;margin-bottom:6px"><i class="lamp"></i>مفتوح الآن</span><br><span class="timer" data-end="${a.end_at}"></span>` : `<span class="pill ${a.status === 'sold' ? 'r' : ''}">${a.status === 'sold' ? 'تم البيع' : a.status === 'no_sale' ? 'انتهى بلا مزايدات' : 'مغلق'}</span>`}</div></div>`;
    $('#bids').innerHTML = a.bids.length ? a.bids.map((b) => `<div class="bidrow ${b.rank === 1 ? 'lead' : ''} ${b.mine ? 'me' : ''}"><span>${b.rank === 1 ? '🏆 ' : ''}${esc(b.label)} <small class="mut">${new Date(b.at).toLocaleTimeString('ar-SA', { timeStyle: 'medium', timeZone: 'Asia/Riyadh' })}</small></span><b>${money(b.amount)}</b></div>`).join('') : '<div class="mut">لا توجد مزايدات بعد</div>';
    const s2 = [a.is_open, a.entered, a.my_deposit, a.wallet, a.has_package, a.next_min, a.is_top, a.status, a.can_close, a.bids_count, a.contact ? a.contact.phone : ''].join('|');
    if (s2 === sig) return; sig = s2;
    let h = '';
    const cbox = a.contact ? `<div class="card" style="background:#f6f1de;margin:10px 0 0"><b>${a.contact.role === 'buyer' ? '👤 بيانات المشتري' : '🏪 بيانات البائع'}</b><div class="kv"><span>الاسم</span><b>${esc(a.contact.name)}</b></div><div class="kv"><span>الجوال</span><b><a href="tel:${esc(a.contact.phone)}" style="color:var(--g)">${esc(a.contact.phone)}</a></b></div></div>` : '';
    if (a.is_seller) h = `<div class="mut">هذا مزادك.</div>${a.can_cancel ? '<button class="btn red sm" id="cx">إلغاء المزاد</button>' : ''}${a.can_close ? `<button class="btn gold block" id="cl" style="margin-top:8px">🔨 إغلاق المزاد وبيعه الآن بـ ${money(a.price)}</button><p class="mut" style="text-align:center">يُباع لأعلى مزايد حالياً ولا يمكن التراجع.</p>` : ''}${cbox}${a.order ? `<a class="btn block" style="margin-top:10px" href="#/o/${a.order.id}">متابعة الطلب</a>` : ''}`;
    else if (a.is_winner) h = `<div style="text-align:center"><div style="font-size:42px">🎉</div><b>ثبت عليك المزاد بمبلغ ${money(a.final_price)}</b></div>${cbox}<a class="btn gold block" style="margin-top:10px" href="#/o/${a.order.id}">إتمام الدفع ومتابعة الطلب</a>`;
    else if (!a.is_open) h = '<div class="mut" style="text-align:center">انتهى هذا المزاد</div>';
    else if (me.bid_ban_until) h = `<div class="err" style="text-align:center">أنت موقوف عن دخول المزادات حتى ${day(me.bid_ban_until)} لأنك لم تدفع مزاداً فزت به. صودر عربونه.</div>`;
    else if (!a.entered) h = `<button class="btn gold block" id="enter">${a.has_package ? 'ادخل المزاد وزايد' : `اشترك وادخل المزاد (${money(a.package_fee)})`}</button><p class="mut" style="text-align:center">${a.has_package ? 'اشتراكك فعّال 🎟️' : `اشتراك خدمة المزاد ${money(a.package_fee)} كل ${a.package_days} يوماً (غير مستردّ)`}.<br>وكل مزايدة يُحجز لها عربون ${money(a.bid_deposit)} من محفظتك.</p>`;
    else if (a.is_top) h = `<div style="text-align:center"><b style="color:var(--g)">✅ مزايدتك هي الأعلى حالياً</b><div class="mut">عربونك في هذا المزاد: ${money(a.my_deposit)} — يُخصم من السلعة إن فزت</div></div>`;
    else h = `<label>مزايدتك (الحد الأدنى ${money(a.next_min)})</label><input id="amt" type="number" inputmode="numeric" value="${a.next_min}" min="${a.next_min}">
      <div class="row" style="margin-bottom:10px">${[0, 10, 50, 100].map((x) => `<button class="btn line sm" data-add="${x}">${x ? '+' + x : 'الأدنى'}</button>`).join('')}</div>
      <button class="btn gold block" id="bid">زايد الآن</button><p class="mut" style="text-align:center">عربون كل مزايدة <b>${money(a.bid_deposit)}</b> يُحجز من محفظتك (رصيدك ${money(a.wallet)}). يعود إليك إن لم تفز، ويُخصم من سعر السلعة إن فزت.${a.my_deposit ? `<br>عربونك المحجوز هنا: ${money(a.my_deposit)}` : ''}</p>`;
    $('#act').innerHTML = h;
    $('#cl') && ($('#cl').onclick = () => { if (confirm(`سيُغلق المزاد الآن ويُباع لأعلى مزايد بمبلغ ${money(a.price)}. هل أنت متأكد؟`)) run(async () => { await api('POST', `/auctions/${id}/close`); toast('أُغلق المزاد وتم البيع ✔'); a = await api('GET', `/auctions/${id}`); sig = ''; paint(); }, $('#cl')); });
    $('#cx') && ($('#cx').onclick = () => run(async () => { await api('POST', `/auctions/${id}/cancel`); location.hash = '#/my'; }));
    document.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => { $('#amt').value = a.next_min + Number(b.dataset.add); }));
    $('#bid') && ($('#bid').onclick = () => run(async () => {
      a = await api('POST', `/auctions/${id}/bid`, { amount: Number($('#amt').value) }); skew = a.server_now - Date.now(); toast('تمت مزايدتك ✔'); sig = ''; paint();
    }, $('#bid')));
    $('#enter') && ($('#enter').onclick = () => {
      const m = modal(`<h3>شروط الدخول</h3><p>الشحن في هذا المزاد: <b>${shipDetail(a)}</b>.</p>
        <p class="mut">${a.has_package ? 'اشتراكك فعّال.' : `سيُخصم اشتراك خدمة المزاد ${money(a.package_fee)} من محفظتك لمدة ${a.package_days} يوماً (غير مستردّ)، ويتجدد تلقائياً ويمكنك إيقاف التجديد من حسابك.`}<br>مع كل مزايدة يُحجز عربون ${money(a.bid_deposit)}: يعود إليك إن لم تفز، ويُخصم من سعر السلعة إن فزت. إن ثبت عليك المزاد فعليك الدفع خلال ${cfg.pay_hours} ساعة.</p>
        <div class="row"><button class="btn" id="yes">موافق</button><button class="btn line" id="no">لا أوافق</button></div>`);
      $('#no', m).onclick = () => m.remove();
      $('#yes', m).onclick = () => run(async () => {
        try { if (!a.has_package) await api('POST', '/package/buy'); await api('POST', `/auctions/${id}/enter`, { accept_shipping: true }); m.remove(); a = await api('GET', `/auctions/${id}`); sig = ''; paint(); }
        catch (e) { m.remove(); toast(e.message); if (/رصيد/.test(e.message)) setTimeout(() => (location.hash = '#/wallet'), 1200); if (/توثيق/.test(e.message)) setTimeout(() => (location.hash = '#/profile'), 1200); }
      }, $('#yes', m));
    });
  };
  paint();
  $('#rep').onclick = (e) => { e.preventDefault(); const r = prompt('اذكر سبب البلاغ'); if (r) run(async () => { await api('POST', `/auctions/${id}/report`, { reason: r }); toast('وصل بلاغك للمشرف'); }); };
  every(async () => { a = await api('GET', `/auctions/${id}`); skew = a.server_now - Date.now(); paint(); }, 2000);
}

// ---- بيع سلعة ----
async function sell() {
  const v = me.verified.seller.status;
  if (v !== 'approved') return (view.innerHTML = `<div class="card"><h2>اعرض سلعتك للمزاد</h2><p>لعرض السلع يجب توثيق حسابك كبائع${v === 'pending' ? ' — طلبك قيد المراجعة' : ''}.</p><a class="btn block" href="#/profile">${v === 'pending' ? 'حالة التوثيق' : 'وثّق حسابي'}</a></div>`);
  if (!me.iban) return (view.innerHTML = '<div class="card"><h2>الآيبان مطلوب</h2><p>أضف رقم الآيبان لاستلام قيمة مبيعاتك.</p><a class="btn block" href="#/profile">إضافة الآيبان</a></div>');
  if (!me.zone) return (view.innerHTML = '<div class="card"><h2>فعّل موقعك</h2><p>يُعرض مزادك لأهل مدينتك داخل النطاق.</p><button class="btn block" id="loc">📍 تحديد موقعي</button></div>', ($('#loc').onclick = locate));
  const photos = [];
  view.innerHTML = `<h2 style="margin-bottom:10px">🔨 عرض سلعة (مزاد أو بيع مباشر)</h2><div class="card">
    <label>عنوان السلعة</label><input id="t" maxlength="80" placeholder="مثال: شاشة تلفزيون 55 بوصة">
    <label>الوصف والحالة</label><textarea id="d" rows="4" maxlength="1500" placeholder="اذكر الحالة والعيوب إن وجدت"></textarea>
    <div class="grid"><div><label>التصنيف</label><select id="c">${cfg.categories.map((c) => `<option value="${c.id}">${c.icon} ${c.name}</option>`).join('')}</select></div>
    <div><label>الحالة</label><select id="cn"><option value="used">مستعمل</option><option value="new">جديد</option></select></div></div>
    <label>نوع الإعلان</label><select id="kd"><option value="auction">🔨 مزاد</option><option value="fixed">🏷️ عرض سلعة للبيع (سعر ثابت)</option></select>
    <div id="boxA"><label>سعر بداية المزاد (ر.س) — هو أقل سعر</label><input id="p" type="number" inputmode="numeric" min="1">
    <label>مدة المزاد (دقيقة) من ${cfg.min_minutes} إلى ${cfg.max_minutes}</label><input id="m" type="number" inputmode="numeric" value="${cfg.default_minutes}" min="${cfg.min_minutes}" max="${cfg.max_minutes}"></div>
    <div id="boxF" hidden><label>السعر العادي (ر.س)</label><input id="lp" type="number" inputmode="numeric" min="1">
      <label>الخصم</label><select id="dt"><option value="">بدون خصم</option><option value="pct">نسبة مئوية %</option><option value="amount">مبلغ مقطوع (ر.س)</option></select>
       <label>الكمية المتوفرة</label><input id="qt" type="number" inputmode="numeric" min="1" max="1000" value="1"><div class="mut">تنقص تلقائياً مع كل طلب، ويُقفل الإعلان عند نفادها. إن لم يدفع مشترٍ تعود كميته للإعلان.</div>
      <div id="dvb" hidden><input id="dv" type="number" inputmode="numeric" min="1" placeholder="قيمة الخصم"></div><div id="dpv" class="mut"></div></div>
    <label>من يشاهد الإعلان؟</label><select id="au"><option value="city">📍 أهل مدينتي فقط (${esc(me.zone.name)})</option><option value="all">🇸🇦 جميع مدن المملكة</option></select>
    <div id="shb"><label>الشحن</label><select id="sm"><option value="free">🚚 شحن مجاني (على البائع)</option><option value="paid">💰 شحن بمبلغ (على المشتري)</option></select>
      <div id="shp" hidden><label>مبلغ الشحن (ر.س)</label><input id="sf" type="number" inputmode="numeric" min="1">
      <label>اسم شركة الشحن</label><input id="cn2" maxlength="40" placeholder="مثال: سمسا"><label>رقم هاتف التواصل مع الشركة</label><input id="cp" type="tel" inputmode="tel" dir="ltr" placeholder="920000000">
      <label>مدة التوصيل المتوقعة: <b id="sdl">3</b> أيام</label><input id="sd" type="range" min="1" max="5" step="1" value="3" style="width:100%"><div class="row mut" style="justify-content:space-between"><span>1</span><span>2</span><span>3</span><span>4</span><span>5</span></div></div></div>
    <div id="dgn" class="mut" hidden>💳 المنتج الرقمي لا يحتاج شحناً: تُسلّم الكود أو الاشتراك للمشتري عبر المحادثة داخل الطلب.</div>
    <label>الصور (حتى 5)</label><div class="photos" id="ph"></div><div class="err" id="e"></div>
    <button class="btn gold block" id="pub" style="margin-top:12px">نشر المزاد</button></div>`;
  const paintPh = () => { $('#ph').innerHTML = photos.map((u) => `<div class="pp" style="background-image:url('${u}')"></div>`).join('') + (photos.length < 5 ? '<div class="pp add" id="addph">+</div>' : ''); $('#addph') && ($('#addph').onclick = () => run(async () => { photos.push(await pickImage('public')); paintPh(); })); };
  paintPh();
  const upd = () => {
    const fx = $('#kd').value === 'fixed', dg = $('#c').value === 'digital', pd = $('#sm').value === 'paid';
    $('#boxA').hidden = fx; $('#boxF').hidden = !fx; $('#shb').hidden = dg; $('#dgn').hidden = !dg; $('#shp').hidden = !pd; $('#dvb').hidden = !$('#dt').value;
    $('#pub').textContent = fx ? 'نشر العرض' : 'نشر المزاد'; $('#sdl').textContent = $('#sd').value;
    const lp = Number($('#lp').value), dv = Number($('#dv').value), dt = $('#dt').value;
    const fin = dt === 'pct' ? Math.round(lp * (100 - dv) / 100) : dt === 'amount' ? lp - dv : lp;
    $('#dpv').innerHTML = fx && lp > 0 && dt && dv > 0 && fin > 0 ? `السعر بعد الخصم: <s>${money(lp)}</s> <b style="color:#d00">${money(fin)}</b>` : '';
  };
  ['kd', 'c', 'sm', 'dt', 'dv', 'lp', 'sd'].forEach((k) => { $('#' + k).oninput = upd; $('#' + k).onchange = upd; });
  upd();
  $('#pub').onclick = () => run(async () => {
    const fx = $('#kd').value === 'fixed';
    const body = { title: $('#t').value, description: $('#d').value, category_id: $('#c').value, condition: $('#cn').value, kind: $('#kd').value, audience: $('#au').value, photos };
    if (fx) Object.assign(body, { qty: Number($('#qt').value || 1), list_price: Number($('#lp').value), disc_type: $('#dt').value || undefined, disc_value: $('#dt').value ? Number($('#dv').value) : undefined });
    else Object.assign(body, { start_price: Number($('#p').value), duration_min: Number($('#m').value) });
    if ($('#c').value !== 'digital') {
      body.ship_mode = $('#sm').value;
      if (body.ship_mode === 'paid') Object.assign(body, { ship_fee: Number($('#sf').value), carrier_name: $('#cn2').value, carrier_phone: $('#cp').value, ship_days: Number($('#sd').value) });
    }
    const r = await api('POST', '/auctions', body);
    toast(fx ? 'نُشر عرضك' : 'نُشر مزادك'); location.hash = `#/a/${r.id}`;
  }, $('#pub'));
}

// ---- مزاداتي وطلباتي ----
const ST = { pending_payment: 'بانتظار الدفع', payment_review: 'مراجعة الدفع', paid: 'مدفوع — بانتظار الشحن', shipped: 'تم الشحن', received: 'تم الاستلام', released: 'حُوّل المبلغ', defaulted: 'لم يُدفع', cancelled: 'ملغي' };
async function mine(tab = 'orders') {
  view.innerHTML = `<div class="tabs">${[['orders', 'طلباتي'], ['selling', 'أبيعها'], ['bidding', 'مزايداتي']].map(([k, l]) => `<button data-t="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div><div id="list"><div class="spinner"></div></div>`;
  document.querySelectorAll('[data-t]').forEach((b) => (b.onclick = () => mine(b.dataset.t)));
  if (tab === 'orders') {
    const d = await api('GET', '/orders');
    $('#list').innerHTML = d.items.length ? d.items.map((o) => `<a class="card" style="display:block" href="#/o/${o.id}"><div class="row"><b>${esc(o.title)}</b><span class="pill ${o.status === 'pending_payment' ? 'r' : 'g'}" style="flex:none">${ST[o.status]}</span></div><div class="mut">${o.me === 'buyer' ? 'شراء' : 'بيع'} · ${money(o.price)}</div></a>`).join('') : '<div class="empty">لا توجد طلبات بعد</div>';
  } else {
    const d = await api('GET', `/auctions?scope=mine_${tab}`);
    $('#list').innerHTML = d.items.length ? `<div class="grid">${d.items.map(acard).join('')}</div>` : '<div class="empty">لا شيء هنا بعد</div>';
  }
}

// ---- صفحة الطلب (مراحل السلعة) ----
const starsTxt = (n) => { const k = Math.round(n || 0); return '★'.repeat(k) + '☆'.repeat(5 - k); };
const ratingLine = (r) => (r && r.count ? `<span style="color:#C9A24B;letter-spacing:1px">${starsTxt(r.avg)}</span> <b>${r.avg}</b> <span class="mut">(${r.count} تقييم)</span>` : '<span class="mut">لا تقييمات بعد</span>');
const starPick = (key, label) => `<div class="kv" style="align-items:center"><span>${label}</span><span class="sp" data-k="${key}" data-v="0" style="font-size:26px;letter-spacing:2px;cursor:pointer;color:#C9A24B;direction:ltr">${[1, 2, 3, 4, 5].map((i) => `<i data-s="${i}" style="font-style:normal">☆</i>`).join('')}</span></div>`;
async function orderPage(id) {
  const o = await api('GET', `/orders/${id}`);
  const cur = { pending_payment: 1, payment_review: 1, paid: 2, shipped: 3, received: 4, released: 5 }[o.status] ?? 0;
  const steps = ['ثبت المزاد', 'الدفع', 'الشحن', 'الاستلام', 'تحويل المبلغ'];
  let act = '';
  if (o.me === 'buyer' && o.status === 'pending_payment') act = `<div class="card"><h3>ادفع قيمة الطلب</h3><p>${o.qty > 1 ? `${o.qty} × ${money(o.unit_price)}<br>` : ''}قيمة السلعة ${money(o.price)}${o.ship_fee ? ` + الشحن ${money(o.ship_fee)}` : ''}${o.credit ? ` − عربونك ${money(o.credit)}` : ''}<br>المطلوب تحويله: <b>${money(o.due)}</b> — المهلة حتى ${when(o.pay_due_at)}</p><pre class="mut" style="white-space:pre-wrap;font-family:inherit">${esc(o.bank_info || 'بيانات التحويل ستظهر هنا')}</pre>
    <label>رقم الحوالة</label><input id="ref"><div class="photos" id="pp"></div><button class="btn block" id="pay" style="margin-top:10px">تم الدفع — إرسال للمراجعة</button></div>`;
  else if (o.me === 'buyer' && o.status === 'payment_review') act = '<div class="card">⏳ بيانات حوالتك قيد المراجعة من المشرف المالي.</div>';
  else if (o.me === 'seller' && o.status === 'pending_payment') act = '<div class="card">⏳ بانتظار دفع المشتري.</div>';
  else if (o.me === 'seller' && o.status === 'payment_review') act = '<div class="card">⏳ المنصة تراجع دفع المشتري.</div>';
  else if (o.me === 'seller' && o.status === 'paid') act = `<div class="card"><h3>اشحن السلعة</h3><p class="mut">المبلغ محفوظ لدى المنصة. ${o.shipping_by === 'seller' ? 'الشحن عليك.' : 'الشحن على المشتري: سلّمها لشركة الشحن التي يحددها.'}</p>${o.digital ? '<p>سلّم الكود أو بيانات الاشتراك للمشتري عبر المحادثة أسفل الصفحة، ثم اضغط التأكيد.</p><button class="btn block" id="ship">تم تسليم المنتج الرقمي</button>' : `${o.ship_mode === 'paid' ? `<p class="mut">شركة الشحن المحددة في إعلانك: ${esc(o.carrier_name || '')} ${esc(o.carrier_phone || '')}</p>` : ''}<label>شركة الشحن</label><input id="car" value="${esc(o.carrier_name || '')}"><label>رقم البوليصة</label><input id="wb"><label>موعد الوصول المتوقع</label><input id="eta" placeholder="مثال: بعد يومين" value="${o.ship_days ? 'خلال ' + o.ship_days + ' أيام' : ''}"><button class="btn block" id="ship">تأكيد الشحن</button>`}</div>`;
  else if (o.me === 'buyer' && o.status === 'paid') act = '<div class="card">✅ تم تأكيد دفعك. بانتظار شحن البائع.</div>';
  else if (o.me === 'buyer' && o.status === 'shipped') act = `<div class="card"><h3>استلمت السلعة؟</h3><p class="mut">صوّر السلعة بعد وصولها ثم أغلق الطلب. إن وجدت مشكلة تواصل مع الدعم قبل الإغلاق.</p><div class="photos" id="pp"></div><label>ملاحظة (اختياري)</label><input id="nt"><button class="btn block" id="rcv">تم الاستلام وإغلاق الطلب</button></div>`;
  else if (o.status === 'received') act = `<div class="card">📦 تم الاستلام. ${o.me === 'seller' ? `سيُحوَّل مبلغك (${money(o.payout)}) بعد ${day(o.release_at)}.` : 'سيُحوَّل المبلغ للبائع بعد مدة الحماية.'}</div>`;
  else if (o.status === 'released') act = `<div class="card">💸 حُوّل المبلغ بتاريخ ${day(o.released_at)}.</div>`;
  else if (o.status === 'defaulted') act = '<div class="card err">لم يُدفع المبلغ في المهلة وأُلغي الطلب.</div>';
  const isB = o.rate_role === 'seller';
  const rateCard = o.me === 'staff' ? '' : o.can_rate ? `<div class="card"><h3>⭐ قيّم ${isB ? 'البائع' : 'المشتري'}</h3>${isB ? [['s1', 'سرعة الشحن'], ['s2', 'جودة المنتج'], ['s3', 'جودة التغليف']] .map((x) => starPick(...x)).join('') : [['s1', 'سرعة الدفع'], ['s2', 'حسن التعامل']].map((x) => starPick(...x)).join('')}
    <input id="rc" placeholder="تعليق (اختياري)" maxlength="300"><button class="btn block" id="rsend">إرسال التقييم</button></div>` : o.my_rating ? `<div class="card">⭐ تقييمك: <span style="color:#C9A24B">${starsTxt((o.my_rating.s1 + o.my_rating.s2 + (o.my_rating.s3 || 0)) / (o.my_rating.s3 ? 3 : 2))}</span></div>` : '';
  const chatCard = `<div class="card" id="chatc"><h3>💬 محادثة ${o.me === 'buyer' ? 'مع البائع' : o.me === 'seller' ? 'مع المشتري' : 'الطرفين'}</h3><div id="cm" style="max-height:280px;overflow:auto"></div>
    ${o.me === 'staff' ? '<div class="mut">عرض للقراءة فقط</div>' : '<div class="mut" style="font-size:12px">يُمنع الاتفاق على الدفع أو البيع خارج المنصة.</div><div class="row" style="margin-top:6px"><input id="ct" placeholder="اكتب رسالتك" maxlength="800" style="margin:0"><button class="btn sm" id="cs" style="flex:none">إرسال</button></div>'}</div>`;
  view.innerHTML = `<a href="#/my" class="mut">← طلباتي</a><div class="card" style="margin-top:8px"><div class="row"><b>${esc(o.title)}${o.qty > 1 ? ` × ${o.qty}` : ''}</b><span class="pill g" style="flex:none">${ST[o.status]}</span></div>
    <div class="steps">${steps.map((s, i) => `<div class="${i < cur ? 'done' : i === cur ? 'cur' : ''}">${s}</div>`).join('')}</div>
    <div class="kv"><span>القيمة</span><b>${money(o.price)}</b></div>${o.credit ? `<div class="kv"><span>عربون مخصوم</span><b>− ${money(o.credit)}</b></div><div class="kv"><span>المطلوب من المشتري</span><b>${money(o.due)}</b></div>` : ''}
    ${o.me !== 'buyer' && o.me !== undefined ? `<div class="kv"><span>عمولة المنصة</span><b>${money(o.commission || 0)}</b></div><div class="kv"><span>صافي البائع</span><b>${money(o.payout || 0)}</b></div>` : ''}
    ${o.carrier ? `<div class="kv"><span>الشحن</span><b>${esc(o.carrier)} · بوليصة ${esc(o.waybill)} · ${esc(o.eta)}</b></div>` : ''}
    ${o.contact ? `<div class="kv"><span>التواصل</span><b>${esc(o.contact.name)} · <a href="tel:${esc(o.contact.phone)}" style="color:var(--g)">${esc(o.contact.phone)}</a></b></div>` : ''}
    ${o.other_rating ? `<div class="kv"><span>تقييم ${o.me === 'buyer' ? 'البائع' : 'المشتري'}</span><span>${ratingLine(o.other_rating)}</span></div>` : ''}
    ${o.receive_photo ? privImg(o.receive_photo) : ''}${o.pay_photo && o.me === 'staff' ? privImg(o.pay_photo) : ''}</div>${act}${rateCard}${chatCard}
    ${o.invoices.map((i) => `<a class="btn line block" style="margin-bottom:8px" href="#/inv/${i.id}">🧾 فاتورة ${i.kind === 'buy' ? 'الشراء' : 'البيع'} ${esc(i.no)}</a>`).join('')}
    <a class="btn line block" href="#/support?order=${o.id}">💬 تواصل مع الدعم بخصوص الطلب</a>`;
  const ph = []; const paintPh = () => { const el = $('#pp'); if (!el) return; el.innerHTML = ph.map((u) => `<img data-priv="${u}" class="pp" style="width:76px;height:76px;border-radius:12px;object-fit:cover" alt="">`).join('') + (ph.length < 1 ? '<div class="pp add" id="adp">📷</div>' : ''); hydrate(el); $('#adp') && ($('#adp').onclick = () => run(async () => { ph.push(await pickImage('private')); paintPh(); })); };
  paintPh();
  document.querySelectorAll('.sp').forEach((sp) => sp.querySelectorAll('i').forEach((i) => (i.onclick = () => { sp.dataset.v = i.dataset.s; sp.querySelectorAll('i').forEach((x) => (x.textContent = Number(x.dataset.s) <= Number(i.dataset.s) ? '★' : '☆')); })));
  $('#rsend') && ($('#rsend').onclick = () => run(async () => {
    const v = {}; document.querySelectorAll('.sp').forEach((sp) => (v[sp.dataset.k] = Number(sp.dataset.v)));
    if (Object.values(v).some((x) => !x)) throw new Error('اختر عدد النجوم لكل بند');
    await api('POST', `/orders/${id}/rate`, { ...v, comment: $('#rc').value }); toast('شكراً لتقييمك ⭐'); orderPage(id);
  }, $('#rsend')));
  let lastN = -1;
  const loadChat = async () => {
    const c = await api('GET', `/orders/${id}/chat`); const box = $('#cm'); if (!box || c.items.length === lastN) return; lastN = c.items.length;
    box.innerHTML = c.items.length ? c.items.map((m) => `<div class="cb ${m.mine ? 'me' : 'th'}">${esc(m.text)}<div class="mut" style="font-size:11px">${when(m.at)}</div></div>`).join('') : '<div class="mut">لا رسائل بعد. ابدأ المحادثة.</div>';
    box.scrollTop = box.scrollHeight;
  };
  loadChat(); every(loadChat, 5000);
  $('#cs') && ($('#cs').onclick = () => run(async () => { const t = $('#ct').value.trim(); if (!t) return; await api('POST', `/orders/${id}/chat`, { text: t }); $('#ct').value = ''; lastN = -1; await loadChat(); }, $('#cs')));
  $('#pay') && ($('#pay').onclick = () => run(async () => { await api('POST', `/orders/${id}/pay`, { ref: $('#ref').value, photo: ph[0] }); toast('أُرسلت للمراجعة'); orderPage(id); }, $('#pay')));
  $('#ship') && ($('#ship').onclick = () => run(async () => { await api('POST', `/orders/${id}/ship`, (o.digital ? { carrier: 'تسليم رقمي', waybill: 'عبر المحادثة', eta: 'فوري' } : { carrier: $('#car').value, waybill: $('#wb').value, eta: $('#eta').value })); toast('تم تأكيد الشحن'); orderPage(id); }, $('#ship')));
  $('#rcv') && ($('#rcv').onclick = () => run(async () => { await api('POST', `/orders/${id}/receive`, { photo: ph[0], note: $('#nt').value }); toast('تم إغلاق الطلب'); orderPage(id); }, $('#rcv')));
  hydrate();
}

// ---- الفاتورة (على شكل إيصال) ----
async function invoicePage(id) {
  const i = await api('GET', `/invoices/${id}`);
  const buy = i.kind === 'buy';
  view.innerHTML = `<div class="rcpt"><div class="stamp">مدفوعة</div><h3>🔨 ${esc(i.seller_info.name)}</h3><div style="text-align:center" class="mut">${esc(i.seller_info.address || '')}${i.seller_info.vat_no ? `<br>الرقم الضريبي: ${esc(i.seller_info.vat_no)}` : ''}</div><hr>
    <div class="kv"><span>${buy ? 'فاتورة شراء' : 'فاتورة بيع'}</span><b>${esc(i.no)}</b></div><div class="kv"><span>التاريخ</span><b>${when(i.created_at)}</b></div><div class="kv"><span>${buy ? 'المشتري' : 'البائع'}</span><b>${esc(i.party.name)}</b></div><hr>
    <div class="kv"><span>${esc(i.item)}</span><b>${money(i.amount)}</b></div>
    ${buy ? '' : `<div class="kv"><span>عمولة المنصة (شاملة الضريبة)</span><b>- ${money(i.commission)}</b></div><div class="kv"><span>منها ضريبة القيمة المضافة</span><b>${money(i.vat)}</b></div>`}<hr>
    <div class="kv" style="font-size:19px"><span>${buy ? 'الإجمالي المدفوع' : 'صافي المبلغ للبائع'}</span><b>${money(i.net)}</b></div></div>
    <button class="btn block noprint" style="margin-top:12px" onclick="window.print()">🖨️ طباعة / حفظ PDF</button>`;
}

// ---- الرسائل والدعم ----
async function inbox() {
  const d = await api('GET', '/messages');
  view.innerHTML = `<h2 style="margin-bottom:10px">✉️ رسائلي</h2>${d.items.length ? d.items.map((m) => `<a class="card" style="display:block;${m.read ? '' : 'border-color:var(--gold)'}" href="${esc(m.link || '#/inbox')}"><b>${esc(m.title)}</b><div>${esc(m.body)}</div><div class="mut">${when(m.created_at)}</div></a>`).join('') : '<div class="empty">لا توجد رسائل</div>'}`;
  await api('POST', '/messages/read'); me.unread_messages = 0; $('#bell .dot').hidden = true;
}
async function support() {
  const oid = new URLSearchParams(location.hash.split('?')[1] || '').get('order');
  const d = await api('GET', '/tickets'); let photo = null;
  view.innerHTML = `<h2 style="margin-bottom:10px">💬 الدعم الفني</h2><div class="card"><label>اكتب مشكلتك أو استفسارك</label><textarea id="tx" rows="4"></textarea><div class="photos" id="pp"></div><button class="btn block" id="snd" style="margin-top:10px">إرسال</button></div>
    ${d.items.map((t) => `<div class="card"><div>${esc(t.text)}</div>${t.reply ? `<div style="background:#f1f8f3;border-radius:10px;padding:8px;margin-top:6px"><b>الدعم:</b> ${esc(t.reply)}</div>` : '<div class="mut">بانتظار الرد…</div>'}<div class="mut">${when(t.created_at)}</div></div>`).join('')}`;
  const paintPh = () => { $('#pp').innerHTML = photo ? `<img data-priv="${photo}" style="width:76px;height:76px;border-radius:12px;object-fit:cover" alt="">` : '<div class="pp add" id="adp">📷</div>'; hydrate($('#pp')); $('#adp') && ($('#adp').onclick = () => run(async () => { photo = await pickImage('private'); paintPh(); })); };
  paintPh();
  $('#snd').onclick = () => run(async () => { await api('POST', '/tickets', { text: $('#tx').value, photo, order_id: oid }); toast('وصلت رسالتك'); support(); }, $('#snd'));
}

// ---- المحفظة ----
function loadOnce(tag, url) {
  return new Promise((res, rej) => {
    if (document.querySelector(`[data-lib="${url}"]`)) return res();
    const el = document.createElement(tag); el.dataset.lib = url;
    if (tag === 'link') { el.rel = 'stylesheet'; el.href = url; res(); } else { el.src = url; el.onload = res; el.onerror = () => rej(new Error('تعذر تحميل نموذج الدفع')); }
    document.head.appendChild(el);
  });
}
async function startPay(amount, pc) {
  const p = await api('POST', '/pay/topup', { amount });
  if (p.mode === 'sim') {
    const m = modal(`<h3>دفع تجريبي</h3><p>سيُضاف <b>${money(amount)}</b> إلى محفظتك بدون أي مبلغ حقيقي (لأغراض التجربة).</p><button class="btn block" id="sim">تأكيد الدفع التجريبي</button>`);
    $('#sim', m).onclick = () => run(async () => { await api('POST', `/pay/sim/${p.payment_id}/confirm`); m.remove(); toast('تم شحن الرصيد ✔'); wallet(); }, $('#sim', m));
    return;
  }
  await loadOnce('link', pc.css); await loadOnce('script', pc.js);
  const m = modal(`<h3>ادفع ${money(amount)}</h3><div class="mysr-form"></div><p class="mut" style="text-align:center">مدى · Visa · Mastercard · Apple Pay${pc.stcpay ? ' · STC Pay' : ''}</p>`);
  window.Moyasar.init({
    element: '.mysr-form', amount: p.amount_halalas, currency: 'SAR', description: 'شحن محفظة Used', publishable_api_key: pc.publishable_key,
    callback_url: p.callback_url, methods: pc.stcpay ? ['creditcard', 'applepay', 'stcpay'] : ['creditcard', 'applepay'], supported_networks: ['mada', 'visa', 'mastercard'],
    apple_pay: { country: 'SA', label: 'Used', validate_merchant_url: 'https://api.moyasar.com/v1/applepay/initiate' },
  });
}
const TXL = { topup: 'شحن', voucher: 'شحن ببطاقة', entry_fee: 'رسوم دخول مزاد', package: 'اشتراك خدمة المزاد', bid_deposit: 'عربون مزايدة', bid_refund: 'استرداد عربون', forfeit_comp: 'تعويض' };
async function wallet() {
  const d = await api('GET', '/wallet'); let photo = null;
  const pc = await api('GET', '/pay/config');
  const res = new URLSearchParams(location.hash.split('?')[1] || '').get('pay');
  if (res) { toast(res === 'ok' ? 'تم شحن رصيدك ✔' : 'لم تكتمل عملية الدفع'); history.replaceState(null, '', '#/wallet'); }
  view.innerHTML = `<h2 style="margin-bottom:10px">💰 محفظتي</h2><div class="card"><div class="mut">الرصيد</div><div class="big">${money(d.balance)}</div>
    ${d.held ? `<div class="mut">عربون محجوز في مزادات جارية: <b>${money(d.held)}</b> (يعود إليك إن لم تفز)</div>` : ''}
    <div class="mut">يُستخدم لعربون المزايدات (${money(cfg.bid_deposit)} لكل مزايدة) واشتراك خدمة المزاد (${money(cfg.package_fee)} كل ${cfg.package_days} يوماً).</div>
    <div class="mut" style="margin-top:6px">${me.package_until ? `🎟️ اشتراك المزادات فعّال حتى ${day(me.package_until)} · التجديد التلقائي: <b>${me.sub_auto ? 'مفعّل' : 'متوقف'}</b>` : 'لا يوجد اشتراك مزادات فعّال'}</div>
    <div class="row" style="margin-top:6px"><button class="btn sm" id="wsub">${me.package_until ? 'تمديد الاشتراك' : 'اشترك'} بـ ${money(cfg.package_fee)}</button>${me.package_until || me.sub_auto === false ? `<button class="btn sm line" id="wauto">${me.sub_auto ? 'إيقاف التجديد التلقائي' : 'تفعيل التجديد التلقائي'}</button>` : ''}</div></div>
    ${pc.mode !== 'manual' ? `<div class="card"><h3>⚡ شحن فوري</h3>${pc.mode === 'sim' ? '<div class="pill r">وضع تجريبي — لا أموال حقيقية</div>' : `<div class="mut">مدى · Visa · Mastercard · Apple Pay${pc.stcpay ? ' · STC Pay' : ''}</div>`}
      <div class="row" style="margin:10px 0">${(pc.quick_amounts || [10, 30, 50, 100, 500]).map((x) => `<button class="btn line sm" data-q="${x}">${x}</button>`).join('')}</div>
      <input id="pa" type="number" inputmode="numeric" placeholder="أو اكتب المبلغ (من ${pc.min} إلى ${pc.max})"><button class="btn gold block" id="payb">ادفع الآن</button></div>` : ''}
    <div class="card"><h3>🎟️ بطاقة شحن</h3><div class="mut">لديك بطاقة شحن (10 / 30 / 50 / 100 / 500 ر.س)؟ اكتب رقمها ورمز الأمان ليُضاف رصيدها فوراً.</div>
      <label>رقم البطاقة (12 رقماً)</label><input id="vs" inputmode="numeric" placeholder="0000-0000-0000" dir="ltr" style="text-align:center;letter-spacing:1px" autocomplete="off">
      <label>رمز الأمان (8 أرقام)</label><input id="vp" inputmode="numeric" placeholder="00000000" dir="ltr" style="text-align:center;letter-spacing:2px" autocomplete="off"><div class="mut">تُفعَّل البطاقة تلقائياً عند شحنها وتُضاف قيمتها كاملة لمحفظتك مرة واحدة.</div><button class="btn gold block" id="rd">اشحن بالبطاقة</button></div>
    <div class="card"><h3>${pc.mode !== 'manual' ? 'أو' : ''} شحن بالتحويل البنكي أو STC Pay</h3>
    <div class="row" style="margin:6px 0">${(pc.quick_amounts || [10, 30, 50, 100, 500]).map((x) => `<button class="btn line sm" data-qb="${x}">${x}</button>`).join('')}</div>${cfg.stcpay_info ? `<div class="kv" style="display:block"><b>STC Pay:</b><pre class="mut" style="white-space:pre-wrap;font-family:inherit;margin:2px 0">${esc(cfg.stcpay_info)}</pre></div>` : ''}<pre class="mut" style="white-space:pre-wrap;font-family:inherit">${esc(cfg.bank_info || 'حوّل المبلغ لحساب المنصة ثم أرسل بيانات الحوالة')}</pre>
    <label>المبلغ</label><input id="am" type="number" inputmode="numeric"><label>رقم الحوالة / العملية</label><input id="rf"><div class="photos" id="pp"></div><button class="btn block" id="tp" style="margin-top:10px">إرسال طلب الشحن</button></div>
    ${d.topups.length ? `<div class="card"><h3>طلبات الشحن</h3>${d.topups.map((t) => `<div class="kv"><span>${money(t.amount)} · ${day(t.created_at)}</span><b>${{ pending: 'قيد المراجعة', approved: 'تم', rejected: 'مرفوض: ' + esc(t.reject_reason) }[t.status]}</b></div>`).join('')}</div>` : ''}
    ${d.txs.length ? `<div class="card"><h3>الحركات</h3>${d.txs.map((t) => `<div class="kv"><span>${TXL[t.kind] || t.kind}${t.kind === 'voucher' && t.ref ? `<div dir="ltr" style="text-align:right;font-size:12px;color:var(--mut)">${esc(t.ref.replace('بطاقة شحن ', ''))}</div>` : ''}<div class="mut" style="font-size:12px">${when(t.created_at)}</div></span><b style="color:${t.amount > 0 ? 'var(--ok)' : 'var(--red)'}">${t.amount > 0 ? '+' : ''}${t.amount}</b></div>`).join('')}</div>` : ''}`;
  const paintPh = () => { $('#pp').innerHTML = photo ? `<img data-priv="${photo}" style="width:76px;height:76px;border-radius:12px;object-fit:cover" alt="">` : '<div class="pp add" id="adp">📷</div>'; hydrate($('#pp')); $('#adp') && ($('#adp').onclick = () => run(async () => { photo = await pickImage('private'); paintPh(); })); };
  paintPh();
  $('#wsub').onclick = () => run(async () => { await api('POST', '/package/buy'); me = await api('GET', '/me'); toast('تم الاشتراك ✔'); wallet(); }, $('#wsub'));
  $('#wauto') && ($('#wauto').onclick = () => run(async () => { await api('POST', '/package/auto', { on: !me.sub_auto }); me = await api('GET', '/me'); toast(me.sub_auto ? 'فُعّل التجديد التلقائي' : 'أُوقف التجديد التلقائي'); wallet(); }, $('#wauto')));
  document.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => { $('#pa').value = b.dataset.q; }));
  document.querySelectorAll('[data-qb]').forEach((b) => (b.onclick = () => { $('#am').value = b.dataset.qb; }));
  $('#rd').onclick = () => run(async () => { const r = await api('POST', '/wallet/redeem', { serial: $('#vs').value, pin: $('#vp').value }); toast(`تم شحن ${money(r.amount)} ✔`); wallet(); }, $('#rd'));
  $('#payb') && ($('#payb').onclick = () => run(() => startPay(Number($('#pa').value), pc), $('#payb')));
  $('#tp').onclick = () => run(async () => { await api('POST', '/wallet/topup', { amount: Number($('#am').value), ref: $('#rf').value, photo }); toast('أُرسل الطلب للمراجعة'); wallet(); }, $('#tp'));
}

// ---- حسابي ----
const VL = { suspended: 'العقد موقوف', none: 'غير موثّق', pending: 'قيد المراجعة', approved: 'موثّق ✅', rejected: 'مرفوض' };
async function profile() {
  me = await api('GET', '/me');
  const verBox = (kind, label, why) => {
    const v = me.verified[kind];
    return `<div class="card"><div class="row"><b>توثيق ${label}</b><span class="pill ${v.status === 'approved' ? 'g' : ''}" style="flex:none">${VL[v.status]}</span></div><div class="mut">${why}</div>
      ${v.status === 'rejected' ? `<div class="err">سبب الرفض: ${esc(v.reason)}</div>` : ''}
      ${v.status === 'none' || v.status === 'rejected' ? `<button class="btn sm" data-wiz="${kind}" style="margin-top:8px">ابدأ التوثيق وتوقيع العقد</button>` : ''}${v.contract_id ? `<button class="btn sm line" data-ct="${v.contract_id}" style="margin-top:8px">📄 عرض العقد الموقّع</button>` : ''}</div>`;
  };
  view.innerHTML = `<div class="card"><h2>${esc(me.name)}</h2><div class="mut">${esc(me.phone)} ${me.role !== 'user' ? `· <span class="pill g">${{ admin: 'مشرف عام', finance: 'مشرف مالي', support: 'دعم فني' }[me.role]}</span>` : ''}</div>
      ${me.zone ? `<div class="mut">📍 نطاق ${esc(me.zone.name)}</div>` : ''}<button class="btn line sm" id="loc" style="margin-top:8px">📍 تحديث موقعي</button></div>
    ${me.role === 'user' ? `<div class="card"><b>⭐ تقييماتي</b><div class="kv"><span>كبائع</span><span>${ratingLine(me.rating_seller)}</span></div><div class="kv"><span>كمشتري</span><span>${ratingLine(me.rating_buyer)}</span></div>${me.rating_seller.count ? `<div class="mut">سرعة الشحن ${me.rating_seller.s1} · جودة المنتج ${me.rating_seller.s2} · التغليف ${me.rating_seller.s3}</div>` : ''}</div><div class="card"><div class="row"><div><div class="mut">رصيد المحفظة</div><div class="big" style="font-size:26px">${money(me.wallet)}</div></div><a class="btn sm gold" href="#/wallet" style="flex:none">شحن الرصيد</a></div>
      <hr style="border:0;border-top:1px dashed var(--line)"><b>🎟️ اشتراك خدمة المزاد</b><div class="mut">${me.package_until ? `فعّال حتى ${day(me.package_until)} · التجديد التلقائي: ${me.sub_auto ? 'مفعّل' : 'متوقف'}` : `${money(cfg.package_fee)} كل ${cfg.package_days} يوماً — شرط الدخول للمزادات (العربون ${money(cfg.bid_deposit)} لكل مزايدة)`}</div>
      <div class="row" style="margin-top:8px"><button class="btn sm" id="pkg">${me.package_until ? 'تمديد' : 'اشتراك'} بـ ${money(cfg.package_fee)}</button>${me.package_until || !me.sub_auto ? `<button class="btn sm line" id="pauto">${me.sub_auto ? 'إيقاف التجديد' : 'تفعيل التجديد'}</button>` : ''}</div></div>
      ${verBox('bidder', 'المزايد', 'مطلوب للدخول للمزادات والمزايدة.')}${verBox('seller', 'البائع', 'مطلوب لعرض السلع للبيع.')}
      <div class="card"><label>رقم الآيبان (لاستلام قيمة مبيعاتك)</label><input id="ib" value="${esc(me.iban)}" placeholder="SA…" dir="ltr"><button class="btn sm" id="sib">حفظ</button></div>` : ''}
    <div class="card"><label>اسمك</label><input id="nm" value="${esc(me.name)}"><button class="btn sm" id="snm">حفظ الاسم</button></div>
    <div class="card"><b>🔔 إشعارات الجوال</b><div class="mut" id="pst"></div><button class="btn sm" id="push" style="margin-top:6px">تفعيل الإشعارات</button>
      <div class="mut" style="margin-top:6px">على الآيفون: أضف التطبيق للشاشة الرئيسية أولاً (مشاركة ← إضافة للشاشة الرئيسية).</div></div>
    <a class="btn line block" style="margin-bottom:8px" href="#/support">💬 الدعم الفني</a>
    <button class="btn red block" id="out">تسجيل الخروج</button>`;
  $('#loc').onclick = locate;
  $('#pkg') && ($('#pkg').onclick = () => run(async () => { await api('POST', '/package/buy'); toast('تم تفعيل الاشتراك'); profile(); }, $('#pkg')));
  $('#pauto') && ($('#pauto').onclick = () => run(async () => { await api('POST', '/package/auto', { on: !me.sub_auto }); toast(me.sub_auto ? 'أُوقف التجديد التلقائي' : 'فُعّل التجديد التلقائي'); me = await api('GET', '/me'); profile(); }, $('#pauto')));
  $('#sib') && ($('#sib').onclick = () => run(async () => { await api('PATCH', '/me', { iban: $('#ib').value }); toast('تم الحفظ'); }, $('#sib')));
  $('#snm').onclick = () => run(async () => { await api('PATCH', '/me', { name: $('#nm').value }); toast('تم الحفظ'); }, $('#snm'));
  $('#out').onclick = logout;
  const photos = {};
  document.querySelectorAll('[data-wiz]').forEach((b) => (b.onclick = () => verifyWizard(b.dataset.wiz)));
  document.querySelectorAll('[data-ct]').forEach((b) => (b.onclick = () => run(() => showContract(b.dataset.ct), b)));
  pushUi();
}
async function pushUi() {
  const b = $('#push'), st = $('#pst'); if (!b) return;
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) { st.textContent = 'المتصفح لا يدعم إشعارات الدفع'; b.hidden = true; return; }
  const on = (await api('GET', '/push/status')).subscribed;
  st.textContent = on ? '✅ مفعّلة على هذا الجهاز' : 'فعّلها لتصلك مزايدات منافسيك ونتائج المزادات.';
  b.textContent = on ? 'إيقاف' : 'تفعيل الإشعارات';
  b.onclick = () => run(async () => {
    const reg = await navigator.serviceWorker.ready;
    if (on) { const s = await reg.pushManager.getSubscription(); if (s) { await api('POST', '/push/unsubscribe', { endpoint: s.endpoint }); await s.unsubscribe(); } return pushUi(); }
    if ((await Notification.requestPermission()) !== 'granted') throw new Error('لم يُسمح بالإشعارات');
    const key = (await api('GET', '/push/key')).key, pad = '='.repeat((4 - (key.length % 4)) % 4);
    const raw = atob((key + pad).replace(/-/g, '+').replace(/_/g, '/'));
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
    await api('POST', '/push/subscribe', sub.toJSON()); toast('فُعّلت الإشعارات'); pushUi();
  }, b);
}

// ================= لوحات الإدارة =================
const lst = (items, fn, empty = 'لا توجد عناصر') => (items.length ? items.map(fn).join('') : `<div class="empty">${empty}</div>`);
async function staffHome() {
  if (!isStaff()) return (location.hash = '#/');
  const o = await api('GET', '/admin/overview'); const r = me.role;
  const tile = (href, ic, label, n) => `<a class="card" href="${href}" style="display:block;text-align:center;margin:0"><div style="font-size:28px">${ic}</div><b>${label}</b>${n ? `<div><span class="pill r">${n}</span></div>` : ''}</a>`;
  const t = [];
  if (r === 'admin' || r === 'support') t.push(tile('#/s/auctions', '🏷️', 'الإعلانات (مزادات وعروض)'));
  if (r === 'admin' || r === 'support') t.push(tile('#/s/verif', '🪪', 'طلبات التوثيق', o.pending_verifications), tile('#/s/tickets', '💬', 'الدعم والبلاغات', o.open_tickets), tile('#/s/users', '👥', 'المستخدمون والحظر'), tile('#/s/contracts', '📄', 'عقود العملاء'));
  if (r === 'admin' || r === 'finance') t.push(tile('#/s/topups', '💳', 'شحن المحافظ', o.pending_topups), tile('#/s/pay', '🧾', 'مراجعة الدفع', o.payments_review), tile('#/s/out', '💸', 'تحويل للبائعين', o.to_release), tile('#/s/report', '📊', 'التقارير المالية'), tile('#/s/cards', '🎟️', 'بطاقات الشحن'));
  if (r === 'finance') t.push(tile('#/s/tickets', '📦', 'إيصالات الاستلام', o.open_tickets));
  if (r === 'admin') t.push(tile('#/s/settings', '⚙️', 'الإعدادات والنطاقات'), tile('#/s/team', '🧑‍💼', 'الفريق'), tile('#/s/bans', '⛔', 'المحظورون'));
  view.innerHTML = `<h2 style="margin-bottom:10px">لوحة التحكم</h2><div class="grid" style="margin-bottom:12px"><div class="card" style="margin:0"><div class="mut">مزادات مفتوحة</div><div class="big">${o.open_auctions}</div></div><div class="card" style="margin:0"><div class="mut">المستخدمون</div><div class="big">${o.users}</div></div></div><div class="grid">${t.join('')}</div>`;
}
const back = '<a href="#/staff" class="mut">← لوحة التحكم</a>';
async function sVerif() {
  const d = await api('GET', '/staff/verifications');
  view.innerHTML = `${back}<h2 style="margin:8px 0">طلبات التوثيق</h2>${lst(d.items, (v) => `<div class="card"><b>${esc(v.name)}</b> <span class="pill">${v.kind === 'seller' ? 'بائع' : 'مزايد'}</span><div class="mut">${esc(v.phone)} · هوية ${esc(v.id_number)}</div>${privImg(v.id_photo)}${v.contract_id ? `<div class="mut">📄 العقد موقّع برمز OTP · ${when(v.contract_signed_at)} <a href="#" data-ct="${v.contract_id}" style="color:var(--g)">عرض العقد</a></div>` : ''}<div class="row" style="margin-top:8px"><button class="btn sm" data-ok="${v.id}">قبول</button><button class="btn sm red" data-no="${v.id}">رفض</button></div></div>`)}`;
  document.querySelectorAll('[data-ct]').forEach((b) => (b.onclick = (e) => { e.preventDefault(); run(() => showContract(b.dataset.ct)); }));
  document.querySelectorAll('[data-ok]').forEach((b) => (b.onclick = () => run(async () => { await api('POST', `/staff/verifications/${b.dataset.ok}/decide`, { approve: true }); sVerif(); }, b)));
  document.querySelectorAll('[data-no]').forEach((b) => (b.onclick = () => { const r = prompt('سبب الرفض'); if (r) run(async () => { await api('POST', `/staff/verifications/${b.dataset.no}/decide`, { approve: false, reason: r }); sVerif(); }); }));
  hydrate();
}
async function sTopups() {
  const d = await api('GET', '/finance/topups');
  view.innerHTML = `${back}<h2 style="margin:8px 0">طلبات شحن المحافظ</h2>${lst(d.items, (t) => `<div class="card"><b>${esc(t.name)}</b> · ${esc(t.phone)}<div class="big" style="font-size:24px">${money(t.amount)}</div><div class="mut">حوالة: ${esc(t.ref)} · ${when(t.created_at)}</div>${privImg(t.photo)}<div class="row" style="margin-top:8px"><button class="btn sm" data-ok="${t.id}">تأكيد وشحن</button><button class="btn sm red" data-no="${t.id}">رفض</button></div></div>`)}`;
  document.querySelectorAll('[data-ok]').forEach((b) => (b.onclick = () => run(async () => { await api('POST', `/finance/topups/${b.dataset.ok}/decide`, { approve: true }); sTopups(); }, b)));
  document.querySelectorAll('[data-no]').forEach((b) => (b.onclick = () => { const r = prompt('سبب الرفض'); if (r) run(async () => { await api('POST', `/finance/topups/${b.dataset.no}/decide`, { approve: false, reason: r }); sTopups(); }); }));
  hydrate();
}
async function sPay() {
  const d = await api('GET', '/finance/orders?status=payment_review');
  const f = (await api('GET', '/finance/orders?status=defaulted')).items.filter((o) => o.credit > 0 && !o.forfeit_to);
  const fbox = f.length ? `<div class="card" style="background:#fbeee9"><h3>⚠️ عرابين مصادَرة بانتظار قرارك</h3>${f.map((o) => `<div class="card" style="margin:8px 0"><b>${esc(o.title)}</b><div class="mut">المشتري ${esc(o.buyer_name)} لم يدفع · عربون مصادَر ${money(o.credit)}</div><div class="row" style="margin-top:6px"><button class="btn sm" data-fs="${o.id}">تحويله للبائع</button><button class="btn sm line" data-fp="${o.id}">احتفاظ المنصة به</button></div></div>`).join('')}</div>` : '';
  view.innerHTML = `${back}${fbox}<h2 style="margin:8px 0">مراجعة دفع المشترين</h2>${lst(d.items, (o) => `<div class="card"><b>${esc(o.title)}</b><div class="big" style="font-size:24px">${money(o.due)}</div><div class="mut">${o.credit ? `(السلعة ${money(o.price)} − عربون ${money(o.credit)}) · ` : ''}المشتري: ${esc(o.buyer_name)} · حوالة: ${esc(o.pay_ref)}</div>${privImg(o.pay_photo)}<div class="row" style="margin-top:8px"><button class="btn sm" data-ok="${o.id}">تأكيد وصول المبلغ</button><button class="btn sm red" data-no="${o.id}">لم يصل</button></div></div>`)}`;
  document.querySelectorAll('[data-fs],[data-fp]').forEach((b) => (b.onclick = () => { const toS = !!b.dataset.fs; if (confirm(toS ? 'تحويل العربون المصادَر إلى محفظة البائع؟' : 'احتفاظ المنصة بالعربون؟')) run(async () => { await api('POST', `/finance/orders/${b.dataset.fs || b.dataset.fp}/forfeit`, { to: toS ? 'seller' : 'platform' }); toast('تم'); sPay(); }, b); }));
  document.querySelectorAll('[data-ok]').forEach((b) => (b.onclick = () => run(async () => { await api('POST', `/finance/orders/${b.dataset.ok}/payment`, { approve: true }); toast('صدرت الفاتورتان'); sPay(); }, b)));
  document.querySelectorAll('[data-no]').forEach((b) => (b.onclick = () => { const r = prompt('السبب'); if (r) run(async () => { await api('POST', `/finance/orders/${b.dataset.no}/payment`, { approve: false, reason: r }); sPay(); }); }));
  hydrate();
}
async function sOut() {
  const d = await api('GET', '/finance/orders?status=received');
  view.innerHTML = `${back}<h2 style="margin:8px 0">تحويل مبالغ البائعين</h2><p class="mut">تُحوَّل بعد ${cfg.hold_days} أيام عمل من استلام المشتري.</p>${lst(d.items, (o) => `<div class="card"><b>${esc(o.title)}</b><div class="big" style="font-size:24px">${money(o.payout)}</div><div class="mut">آيبان البائع: <span dir="ltr">${esc(o.seller_iban)}</span><br>استلم المشتري: ${day(o.received_at)} · الاستحقاق: ${day(o.release_at)}</div>${privImg(o.receive_photo)}
    ${o.can_release ? `<button class="btn sm block" data-rel="${o.id}" style="margin-top:8px">تم التحويل — أدخل رقم العملية</button>` : '<div class="pill" style="margin-top:8px">لم يحن موعد التحويل</div>'}</div>`)}`;
  document.querySelectorAll('[data-rel]').forEach((b) => (b.onclick = () => { const r = prompt('رقم عملية التحويل البنكي'); if (r) run(async () => { await api('POST', `/finance/orders/${b.dataset.rel}/release`, { ref: r }); toast('أُبلغ البائع'); sOut(); }); }));
  hydrate();
}
let sAucQ = '', sAucSt = '';
async function sAuctions() {
  const d = await api('GET', `/staff/auctions?q=${encodeURIComponent(sAucQ)}&status=${sAucSt}`);
  const SS = { open: 'منشور', sold: 'مباع', removed: 'موقوف', cancelled: 'ألغاه البائع', no_sale: 'بلا بيع' };
  view.innerHTML = `${back}<h2 style="margin:8px 0">🏷️ الإعلانات</h2><div class="card"><input id="aq" placeholder="ابحث بالعنوان أو اسم/جوال البائع" value="${esc(sAucQ)}"><select id="as" style="margin-top:6px"><option value="">كل الحالات</option>${Object.entries(SS).map(([k, v]) => `<option value="${k}" ${k === sAucSt ? 'selected' : ''}>${v}</option>`).join('')}</select><button class="btn block" id="ago" style="margin-top:6px">بحث</button></div>
    ${lst(d.items, (a) => `<div class="card"><div class="row"><b>${esc(a.title)}</b><span class="pill ${a.status === 'open' ? 'g' : ''}" style="flex:none">${SS[a.status] || a.status}</span></div>
      <div class="mut">${a.kind === 'fixed' ? '🏷️ عرض بيع' : '🔨 مزاد'} · ${money(a.final_price || a.current_price)}${a.kind === 'fixed' && a.qty > 1 ? ` · المتوفر ${a.qty_left}/${a.qty}` : ''} · ${esc(a.zone_name)}</div>
      <div class="mut">البائع: ${esc(a.seller_name)} ${esc(a.seller_phone)}</div>
      <div class="row" style="margin-top:6px"><a class="btn line sm" href="#/a/${a.id}">فتح</a>${a.status === 'open' ? `<button class="btn red sm" data-stop="${a.id}">إيقاف / إزالة</button>` : ''}${a.status === 'removed' ? `<button class="btn sm" data-res="${a.id}">إعادة تفعيل</button>` : ''}<button class="btn red sm" data-sban="${a.seller_id}">⛔ حظر البائع</button></div></div>`, 'لا توجد إعلانات')}`;
  $('#ago').onclick = () => { sAucQ = $('#aq').value; sAucSt = $('#as').value; sAuctions(); };
  document.querySelectorAll('[data-stop]').forEach((b) => (b.onclick = () => { const r = prompt('سبب الإيقاف (يصل للبائع)'); if (r) run(async () => { await api('POST', `/admin/auctions/${b.dataset.stop}/remove`, { reason: r }); toast('أُوقف الإعلان'); sAuctions(); }, b); }));
  document.querySelectorAll('[data-sban]').forEach((b) => (b.onclick = () => { const r = prompt('سبب حظر البائع (يُحظر حسابه وجهازه وعنوان الإنترنت وتُزال إعلاناته المفتوحة)'); if (r) run(async () => { await api('POST', `/admin/users/${b.dataset.sban}/ban`, { reason: r }); toast('تم حظر البائع وإزالة إعلاناته'); sAuctions(); }, b); }));
  document.querySelectorAll('[data-res]').forEach((b) => (b.onclick = () => run(async () => { await api('POST', `/staff/auctions/${b.dataset.res}/restore`); toast('أُعيد تفعيله'); sAuctions(); }, b)));
}
async function sTickets() {
  const d = await api('GET', '/staff/tickets');
  const K = { support: 'دعم', report: '🚩 بلاغ مزاد', receipt: '📦 استلام' };
  view.innerHTML = `${back}<h2 style="margin:8px 0">الدعم والبلاغات</h2>${lst(d.items, (t) => `<div class="card"><span class="pill">${K[t.kind]}</span> <b>${esc(t.name)}</b> <span class="mut">${esc(t.phone)}</span>
    ${t.auction_title ? `<div class="mut">المزاد: <a href="#/a/${t.auction_id}" style="color:var(--g)">${esc(t.auction_title)}</a></div>` : ''}${t.order_id ? `<div class="mut"><a href="#/o/${t.order_id}" style="color:var(--g)">فتح الطلب</a></div>` : ''}
    <p>${esc(t.text)}</p>${privImg(t.photo)}<input data-r="${t.id}" placeholder="اكتب الرد…"><div class="row"><button class="btn sm" data-rp="${t.id}">رد وإغلاق</button>${t.kind === 'report' && t.seller_id ? `<button class="btn sm red" data-ban="${t.seller_id}">حظر البائع</button><button class="btn sm line" data-rm="${t.auction_id}">إزالة المزاد</button>` : ''}</div></div>`)}`;
  document.querySelectorAll('[data-rp]').forEach((b) => (b.onclick = () => run(async () => { await api('POST', `/staff/tickets/${b.dataset.rp}/reply`, { reply: $(`[data-r="${b.dataset.rp}"]`).value }); sTickets(); }, b)));
  document.querySelectorAll('[data-ban]').forEach((b) => (b.onclick = () => { const r = prompt('سبب الحظر (يُحظر الحساب والجهاز وعنوان الإنترنت)'); if (r) run(async () => { await api('POST', `/admin/users/${b.dataset.ban}/ban`, { reason: r }); toast('تم الحظر'); sTickets(); }); }));
  document.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = () => { const r = prompt('سبب الإزالة'); if (r) run(async () => { await api('POST', `/admin/auctions/${b.dataset.rm}/remove`, { reason: r }); toast('أُزيل المزاد'); }); }));
  hydrate();
}
async function sContracts(q0) {
  const q = q0 ?? decodeURIComponent(location.hash.split('?q=')[1] || '');
  const d = await api('GET', `/staff/contracts?q=${encodeURIComponent(q)}`); const isA = me.role === 'admin';
  const ST = { active: ['فعّال', 'g'], suspended: ['موقوف', 'r'], deleted: ['محذوف', 'r'] };
  view.innerHTML = `${back}<h2 style="margin:8px 0">📄 عقود العملاء</h2><input id="q" placeholder="اسم، جوال، رقم هوية أو رقم عقد" value="${esc(q)}"><button class="btn sm" id="sq">بحث</button><div style="height:10px"></div>${lst(d.items, (c) => `<div class="card"><div class="row"><b>${esc(c.name)}</b><span class="pill ${ST[c.status][1]}" style="flex:none">${ST[c.status][0]}</span></div>
    <div class="mut">${c.kind === 'seller' ? 'بائع' : 'مزايد'} · ${esc(c.phone)} · هوية ${esc(c.id_number)}</div><div class="mut">عقد ${esc(c.no)} · ${when(c.signed_at)}</div>
    <div class="row" style="margin-top:8px;flex-wrap:wrap"><button class="btn sm line" data-v="${c.id}">عرض</button>
    ${c.status === 'active' ? `<button class="btn sm line" data-sp="${c.id}">إيقاف</button>` : c.status === 'suspended' ? `<button class="btn sm" data-ac="${c.id}">تفعيل</button>` : ''}
    ${isA && c.status !== 'deleted' ? `<button class="btn sm line" data-ed="${c.id}" data-n="${esc(c.name)}" data-i="${esc(c.id_number)}">تعديل</button><button class="btn sm red" data-dl="${c.id}">حذف</button>` : ''}</div></div>`)}`;
  const again = () => sContracts(q);
  $('#sq').onclick = () => sContracts($('#q').value);
  document.querySelectorAll('[data-v]').forEach((b) => (b.onclick = () => run(() => showContract(b.dataset.v), b)));
  document.querySelectorAll('[data-sp]').forEach((b) => (b.onclick = () => { const r = prompt('سبب إيقاف العقد'); if (r) run(async () => { await api('POST', `/staff/contracts/${b.dataset.sp}/status`, { status: 'suspended', reason: r }); again(); }); }));
  document.querySelectorAll('[data-ac]').forEach((b) => (b.onclick = () => run(async () => { await api('POST', `/staff/contracts/${b.dataset.ac}/status`, { status: 'active' }); again(); }, b)));
  document.querySelectorAll('[data-ed]').forEach((b) => (b.onclick = () => { const n = prompt('الاسم الصحيح', b.dataset.n); if (n === null) return; const i = prompt('رقم الهوية/الإقامة', b.dataset.i); if (i === null) return; const r = prompt('سبب التعديل'); if (r) run(async () => { await api('POST', `/staff/contracts/${b.dataset.ed}/edit`, { name: n, id_number: i, reason: r }); toast('عُدّل وسُجّل في سجل العقد'); again(); }); }));
  document.querySelectorAll('[data-dl]').forEach((b) => (b.onclick = () => { const r = prompt('سبب حذف العقد (سيُطلب من العميل توقيع عقد جديد، وتبقى نسخة محفوظة للإدارة)'); if (r) run(async () => { await api('POST', `/staff/contracts/${b.dataset.dl}/delete`, { reason: r }); again(); }); }));
}
async function sUsers(q = '') {
  const d = await api('GET', `/admin/users?q=${encodeURIComponent(q)}`);
  view.innerHTML = `${back}<h2 style="margin:8px 0">المستخدمون</h2><input id="q" placeholder="بحث بالاسم أو الجوال" value="${esc(q)}"><button class="btn sm" id="sq">بحث</button><div style="height:10px"></div>${lst(d.items, (u) => `<div class="card"><div class="row"><b>${esc(u.name)}</b><span class="pill ${u.active ? 'g' : 'r'}" style="flex:none">${u.active ? 'نشط' : 'محظور'}</span></div><div class="mut">${esc(u.phone)} · مخالفات ${u.violations} · محفظة ${money(u.wallet)}</div>${u.ban_reason ? `<div class="err">${esc(u.ban_reason)}</div>` : ''}
    ${u.role === 'user' ? (u.active ? `<a class="btn sm line" href="#/s/contracts?q=${encodeURIComponent(u.phone)}">📄 العقود</a> <button class="btn sm red" data-ban="${u.id}">حظر الحساب والجهاز</button>` : me.role === 'admin' ? `<button class="btn sm" data-un="${u.id}">فك الحظر</button>` : '') : '<span class="pill">إداري</span>'}</div>`)}`;
  $('#sq').onclick = () => sUsers($('#q').value);
  document.querySelectorAll('[data-ban]').forEach((b) => (b.onclick = () => { const r = prompt('سبب الحظر'); if (r) run(async () => { await api('POST', `/admin/users/${b.dataset.ban}/ban`, { reason: r }); sUsers(q); }); }));
  document.querySelectorAll('[data-un]').forEach((b) => (b.onclick = () => run(async () => { await api('POST', `/admin/users/${b.dataset.un}/unban`); sUsers(q); }, b)));
}
async function sReport(p = 'day') {
  const r = await api('GET', `/finance/report?period=${p}`);
  const L = { day: 'اليوم', week: 'هذا الأسبوع', month: 'هذا الشهر', quarter: 'هذا الربع' };
  view.innerHTML = `<div class="noprint">${back}</div><h2 style="margin:8px 0">التقرير المالي — ${L[p]}</h2><div class="tabs noprint">${Object.entries(L).map(([k, l]) => `<button data-p="${k}" class="${k === p ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="card"><div class="mut">من ${when(r.from)} إلى ${when(r.to)}</div>
    <div class="kv"><span>عدد العقود المدفوعة</span><b>${r.orders_count}</b></div><div class="kv"><span>إجمالي مبالغ العقود</span><b>${money(r.sales_total)}</b></div>
    <div class="kv"><span>عمولات البيع</span><b>${money(r.commission)}</b></div><div class="kv"><span>رسوم دخول المزادات</span><b>${money(r.entry_fees)}</b></div><div class="kv"><span>اشتراكات الباقة</span><b>${money(r.packages)}</b></div>
    <div class="kv"><span>إجمالي إيرادات المنصة (شامل الضريبة)</span><b>${money(r.platform_revenue)}</b></div><div class="kv"><span>منها ضريبة القيمة المضافة ${r.vat_pct}%</span><b>${money(r.vat_on_revenue)}</b></div>
    <div class="kv"><span>أموال محجوزة لدى المنصة (للبائعين)</span><b>${money(r.held_funds)}</b></div><div class="kv"><span>حُوّل للبائعين في الفترة</span><b>${money(r.released_in_period)}</b></div></div>
    <div class="card"><h3>العقود</h3>${lst(r.rows, (x) => `<div class="kv"><span>${esc(x.title)} · ${day(x.paid_at)}</span><b>${money(x.price)}</b></div>`)}</div>
    <button class="btn block noprint" onclick="window.print()">🖨️ طباعة التقرير</button>`;
  document.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => sReport(b.dataset.p)));
}
async function sSettings() {
  const d = await api('GET', '/admin/settings'); const s = d.settings; const sms = await api('GET', '/admin/sms').catch(() => null); const mod = await api('GET', '/admin/moderation').catch(() => null);
  const F = [['package_fee', 'اشتراك خدمة المزاد (ر.س) — غير مستردّ'], ['package_days', 'مدة الاشتراك (أيام)'], ['bid_deposit', 'عربون كل مزايدة (ر.س) — يعود للخاسر ويُخصم من سعر الفائز'], ['default_suspend_days', 'إيقاف من فاز ولم يدفع عن المزايدة (أيام) — وعربونه يُصادَر'], ['min_minutes', 'أقل مدة مزاد (دقيقة)'], ['max_minutes', 'أطول مدة مزاد (دقيقة)'], ['default_minutes', 'المدة الافتراضية (دقيقة)'], ['min_increment', 'أقل زيادة بين المزايدات (ر.س)'], ['pay_hours', 'مهلة الدفع بعد ثبوت المزاد (ساعة)'], ['hold_days', 'مدة احتجاز المبلغ بعد الاستلام (أيام عمل)'], ['show_full_names', 'إظهار الأسماء الكاملة للمزايدين (1=نعم، 0=حرف واحد)'], ['reveal_at_close', 'إظهار بيانات المشتري/البائع بعد إغلاق المزاد (1=نعم، 0=بعد الدفع فقط)'], ['pay_stcpay', 'تفعيل STC Pay في الدفع الإلكتروني (1=نعم — بعد تفعيله في مُيسر)'], ['voucher_auto_activate', 'تفعيل بطاقة الشحن تلقائياً لحظة شحنها (1=نعم، 0=تحتاج تفعيلاً يدوياً قبل البيع)'], ['violations_ban', 'مخالفات عدم الدفع قبل الإيقاف']];
  const smsCard = !sms ? '' : `<div class="card"><h3>📨 رسائل التحقق (OTP)</h3>
      ${sms.low ? `<div style="background:#fee2e2;color:#991b1b;border-radius:10px;padding:10px;margin:8px 0;font-weight:700">⚠️ رصيد الرسائل (${esc(String(sms.balance))}) أقل من ${esc(String(sms.alert_below))}. اشحنه من portal.authentica.sa قبل أن يتعذر دخول المستخدمين.</div>` : ''}
      <div class="kv"><span>المزوّد</span><b>${esc(sms.name)}</b></div>
      ${sms.site ? `<div class="kv"><span>الموقع</span><a href="${sms.site}" target="_blank" rel="noopener" dir="ltr">${esc(sms.site.replace('https://', ''))}</a></div><div class="kv"><span>لوحة حسابك (الدخول)</span><a href="${sms.dashboard}" target="_blank" rel="noopener" dir="ltr">${esc(sms.dashboard.replace('https://', ''))}</a></div><div class="kv"><span>رابط الربط (API)</span><span dir="ltr">${esc(sms.api.replace('https://', ''))}</span></div>` : ''}
      ${sms.key_set === null ? '<p class="mut" style="color:#b91c1c">لا يوجد مزوّد رسائل حقيقي: لن تصل رموز الدخول للمستخدمين. اضبط SMS_PROVIDER=authentica في Render.</p>' : `<div class="kv"><span>مفتاح الربط</span><b>${sms.key_set ? 'مضبوط ✓' : 'غير مضبوط ✗'}</b></div>`}
      ${sms.provider === 'authentica' ? `<div class="kv"><span>الرصيد المتبقي</span><b style="font-size:20px">${sms.balance !== null ? esc(String(sms.balance)) : '—'}</b></div>${sms.error ? `<p class="mut" style="color:#b91c1c">${esc(sms.error)}</p>` : ''}
      <label>نبّهني عندما ينزل الرصيد عن (0 = إيقاف)</label><input id="sab" type="number" inputmode="numeric" value="${sms.alert_below}"><button class="btn sm" id="sabs" style="margin-top:6px">حفظ حد التنبيه</button>` : ''}
      <p class="mut">اسم المستخدم والمفتاح ورقم القالب تُحفظ في Render ← Environment ولا تُكتب هنا حفاظاً على أمانها.</p></div>`;
  const modCard = !mod ? '' : `<div class="card"><h3>🛡️ فحص صور الإعلانات</h3>
      <div class="kv"><span>المزوّد</span><b>${esc(mod.provider)}</b></div>
      <div class="kv"><span>مفتاح الربط</span><b>${mod.key_set ? 'مضبوط ✓' : 'غير مضبوط ✗'}</b></div>
      <label>الفحص التلقائي</label><select data-k="image_check"><option value="1" ${mod.on ? 'selected' : ''}>مفعّل</option><option value="0" ${mod.on ? '' : 'selected'}>موقوف</option></select>
      <p class="mut">${mod.key_set ? 'تُفحص صور الإعلانات عند الرفع، وتُرفض الصور الإباحية والعنيفة والممنوعة ويصلك بلاغ في «الدعم والبلاغات». صور الهوية والإيصالات لا تُرسل لأي جهة.' : 'لتفعيل الفحص أضف ANTHROPIC_API_KEY في Render ← Environment ثم أعد النشر.'}</p>
      <p class="mut">اضغط «حفظ» في أسفل الصفحة بعد تغيير الخيار.</p></div>`;
  view.innerHTML = `${back}<h2 style="margin:8px 0">الإعدادات</h2>${smsCard}${modCard}<div class="card"><h3>💼 العمولة والضريبة</h3>
    <label>عمولة المنصة على البيع</label><select data-k="commission_on"><option value="1" ${s.commission_on ? 'selected' : ''}>مفعّلة</option><option value="0" ${s.commission_on ? '' : 'selected'}>مغلقة (بلا عمولة)</option></select>
    <label>نسبة العمولة (%)</label><input data-k="commission_pct" type="number" step="any" min="0" max="50" value="${s.commission_pct}">
    <label>ضريبة القيمة المضافة على رسوم المنصة</label><select data-k="vat_on"><option value="1" ${s.vat_on ? 'selected' : ''}>مفعّلة</option><option value="0" ${s.vat_on ? '' : 'selected'}>مغلقة (بلا ضريبة)</option></select>
    <label>نسبة الضريبة (%)</label><input data-k="vat_pct" type="number" step="any" min="0" max="30" value="${s.vat_pct}">
    <div class="mut">تُطبَّق على الطلبات الجديدة فقط، وما سبق يبقى بنسبه وقت ثبوت المزاد.</div><hr style="border:0;border-top:1px dashed var(--line)">${F.map(([k, l]) => `<label>${l}</label><input data-k="${k}" type="number" step="any" value="${s[k]}">`).join('')}
    <label>بيانات الحساب البنكي للمنصة (تظهر للمشترين)</label><textarea data-k="bank_info" rows="3">${esc(s.bank_info)}</textarea>
    <label>بيانات STC Pay للتحويل (رقم الجوال واسم المستلم)</label><textarea data-k="stcpay_info" rows="2">${esc(s.stcpay_info)}</textarea>
    <label>اسم المنشأة في الفاتورة</label><input data-k="invoice_name" value="${esc(s.invoice_name)}"><label>الرقم الضريبي</label><input data-k="invoice_vat_no" value="${esc(s.invoice_vat_no)}"><label>العنوان</label><input data-k="invoice_address" value="${esc(s.invoice_address)}">
    <button class="btn block" id="sv">حفظ الإعدادات</button></div>
    <div class="card"><h3>نطاق كل مدينة (كم)</h3><div class="mut">المزاد يراه سكان المدينة داخل هذا النطاق فقط. (${d.zones.length} نطاق)</div><div style="max-height:55vh;overflow:auto">${d.zones.map((z) => `<div class="row" style="margin-top:6px"><label style="display:flex;gap:6px;align-items:center;flex:1"><input type="checkbox" data-za="${z.id}" ${z.active ? 'checked' : ''} style="width:auto;margin:0"> ${esc(z.name)}</label><input data-z="${z.id}" type="number" value="${z.radius_km}" style="margin:0;width:110px"></div>`).join('')}</div><div class="mut" style="margin-top:6px">علامة ✓ = النطاق مفعّل. أزلها لإيقافه.</div><button class="btn block" id="sz" style="margin-top:10px">حفظ النطاقات</button><button class="btn line block" id="zadd" style="margin-top:8px">➕ إضافة نطاق جديد</button><button class="btn gold block" id="zall" style="margin-top:8px">🇸🇦 تفعيل كل مدن المملكة</button></div>`;
  const bots = await api('GET', '/admin/bots');
  view.insertAdjacentHTML('beforeend', `<div class="card"><h3>🤖 بوتات المزايدة التجريبية</h3><div class="mut">عند تشغيلها تزايد حسابات تجريبية على أي مزاد تفتحه، وتفوز وتدفع وتستلم تلقائياً لتجرّب كل المراحل. <b>أوقفها واحذفها قبل الإطلاق الحقيقي.</b></div>
    <div class="kv"><span>الحالة</span><b>${bots.enabled ? '🟢 تعمل' : '⚪ متوقفة'}</b></div><div class="kv"><span>الحسابات المنشأة حالياً</span><b>${bots.count}</b></div><label>عدد البوتات لكل مدينة (1–50)</label><input id="botN" type="number" min="1" max="50" value="${bots.target}">
    <div class="row" style="margin-top:10px"><button class="btn sm ${bots.enabled ? 'red' : ''}" id="botT">${bots.enabled ? 'إيقاف البوتات' : 'تشغيل البوتات'}</button><button class="btn sm line" id="botS">حفظ العدد</button><button class="btn sm line" id="botD">حذف كل البوتات</button></div></div>`);
  $('#botS').onclick = () => run(async () => { await api('POST', '/admin/bots', { count: Number($('#botN').value) }); toast('حُفظ عدد البوتات'); sSettings(); }, $('#botS'));
  $('#botT').onclick = () => run(async () => { await api('POST', '/admin/bots', { enabled: !bots.enabled }); sSettings(); }, $('#botT'));
  $('#botD').onclick = () => { if (confirm('سيُوقَف البوتات وتُحذف حساباتها ومزايداتها وطلباتها. متأكد؟')) run(async () => { await api('POST', '/admin/bots/delete'); toast('حُذفت البوتات'); sSettings(); }); };
  $('#sv').onclick = () => run(async () => { const b = {}; document.querySelectorAll('[data-k]').forEach((i) => (b[i.dataset.k] = i.tagName === 'TEXTAREA' || ['bank_info', 'invoice_name', 'invoice_vat_no', 'invoice_address'].includes(i.dataset.k) ? i.value : Number(i.value))); await api('POST', '/admin/settings', b); cfg = await api('GET', '/config'); toast('حُفظت الإعدادات'); }, $('#sv'));
  $('#sabs') && ($('#sabs').onclick = () => run(async () => { await api('POST', '/admin/sms', { alert_below: Number($('#sab').value) }); toast('تم حفظ حد التنبيه'); }, $('#sabs')));
  $('#zall').onclick = () => { if (confirm('سيُضاف ويُفعَّل كل مدن ومحافظات المملكة الرئيسية (نحو 90 مدينة)، ولا تتغير نطاقات المدن الموجودة. متابعة؟')) run(async () => { const r = await api('POST', '/admin/zones/saudi'); toast(`أُضيفت ${r.added} وفُعّلت ${r.activated} — الإجمالي ${r.total}`); sSettings(); }, $('#zall')); };
  $('#zadd').onclick = () => {
    const m = modal(`<h3>إضافة نطاق جديد</h3><label>اسم المدينة / النطاق</label><input id="zn" placeholder="مثال: نجران">
      <label>نصف قطر النطاق (كم)</label><input id="zr" type="number" inputmode="numeric" value="30">
      <button class="btn line block" id="zloc">📍 استخدم موقعي الحالي كمركز</button>
      <label>خط العرض</label><input id="zla" inputmode="decimal" dir="ltr" placeholder="17.4933"><label>خط الطول</label><input id="zlo" inputmode="decimal" dir="ltr" placeholder="44.1277">
      <div class="mut">تقدر تنسخ الإحداثيات من خرائط Google: اضغط مطولاً على مركز المدينة ثم انسخ الرقمين.</div>
      <button class="btn block" id="zs" style="margin-top:10px">حفظ النطاق</button><div class="err" id="e"></div>`);
    $('#zloc', m).onclick = () => navigator.geolocation.getCurrentPosition((p) => { $('#zla', m).value = p.coords.latitude.toFixed(5); $('#zlo', m).value = p.coords.longitude.toFixed(5); toast('تم أخذ موقعك'); }, () => toast('تعذّر تحديد موقعك، اكتب الإحداثيات يدوياً'), { enableHighAccuracy: true, timeout: 10000 });
    $('#zs', m).onclick = () => run(async () => { await api('POST', '/admin/zones', { name: $('#zn', m).value, radius_km: Number($('#zr', m).value), lat: Number($('#zla', m).value), lng: Number($('#zlo', m).value) }); m.remove(); toast('أُضيف النطاق ✔'); sSettings(); }, $('#zs', m));
  };
  $('#sz').onclick = () => run(async () => { for (const i of document.querySelectorAll('[data-z]')) await api('POST', `/admin/zones/${i.dataset.z}`, { radius_km: Number(i.value), active: document.querySelector(`[data-za="${i.dataset.z}"]`).checked }); toast('حُفظت النطاقات'); }, $('#sz'));
}
// ---- بطاقات الشحن: إصدار وتفعيل وبحث وتصدير PDF ----
function pdfFromJpegs(pages) {
  const enc = new TextEncoder(), parts = [], offs = []; let len = 0;
  const push = (x) => { const u = typeof x === 'string' ? enc.encode(x) : x; parts.push(u); len += u.length; };
  const obj = (id, body) => { offs[id] = len; push(`${id} 0 obj\n${body}\nendobj\n`); };
  const n = pages.length, pw = 595.28, ph = 841.89;
  push('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${3 + 3 * i} 0 R`).join(' ')}] >>`);
  pages.forEach((p, i) => {
    const id = 3 + 3 * i, cs = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    obj(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
    obj(id + 1, `<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`);
    offs[id + 2] = len; push(`${id + 2} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.data.length} >>\nstream\n`); push(p.data); push('\nendstream\nendobj\n');
  });
  const total = 3 + 3 * n, xref = len;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) push(`${String(offs[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
const VST = { inactive: 'جاهزة للتفعيل', active: 'مفعّلة', expired: 'منتهية', redeemed: 'مستخدمة', void: 'ملغاة' };
const isoDay = (t) => (t ? new Date(t + 3 * 3600e3).toISOString().slice(0, 10) : '—');
async function cardsPdf(amount, cards, subtitle) {
  try { await document.fonts.load('700 40px Cairo'); await document.fonts.load('400 30px Cairo'); } catch { /* الخط الاحتياطي */ }
  const W = 1240, H = 1754, PER = 24, pages = Math.max(1, Math.ceil(cards.length / PER)), out = [];
  const F = 'Cairo, "Segoe UI", Tahoma, sans-serif', M = '"Courier New", ui-monospace, monospace';
  const stText = (c) => (c.status === 'active' ? `مفعّلة حتى ${isoDay(c.expires_at)}` : VST[c.status] || 'غير مفعّلة');
  for (let p = 0; p < pages; p++) {
    const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
    x.fillStyle = '#0B1F4B'; x.fillRect(0, 0, W, 170); x.fillStyle = '#2F54A8'; x.fillRect(0, 170, W, 8);
    x.fillStyle = '#fff'; x.direction = 'rtl'; x.textAlign = 'right'; x.font = `700 56px ${F}`; x.fillText('Used — بطاقات شحن الرصيد', W - 60, 85);
    x.font = `400 30px ${F}`; x.fillText(`فئة ${amount} ر.س · ${cards.length} بطاقة · ${subtitle}`, W - 60, 135);
    const cols = [{ c: 1150, t: 'م' }, { c: 830, t: 'رقم البطاقة' }, { c: 500, t: 'رمز الأمان' }, { c: 200, t: 'الحالة / الصلاحية' }];
    x.fillStyle = '#EFE6CB'; x.fillRect(40, 205, W - 80, 62); x.fillStyle = '#0B1F4B'; x.textAlign = 'center'; x.font = `700 28px ${F}`;
    cols.forEach((k) => x.fillText(k.t, k.c, 247));
    cards.slice(p * PER, p * PER + PER).forEach((cd, i) => {
      const y = 267 + i * 58; if (i % 2) { x.fillStyle = '#F7F0DF'; x.fillRect(40, y, W - 80, 58); }
      x.fillStyle = '#222'; x.textAlign = 'center'; x.direction = 'ltr';
      x.font = `400 26px ${M}`; x.fillText(String(p * PER + i + 1), cols[0].c, y + 39);
      x.font = `700 32px ${M}`; x.fillText(cd.serial, cols[1].c, y + 40); x.fillText(cd.pin, cols[2].c, y + 40);
      x.direction = 'rtl'; x.font = `400 24px ${F}`; x.fillStyle = cd.status === 'active' ? '#1B3A7A' : '#555'; x.fillText(stText(cd), cols[3].c, y + 38);
    });
    x.strokeStyle = '#d8cfae'; x.lineWidth = 2; x.strokeRect(40, 205, W - 80, 62 + Math.min(PER, cards.length - p * PER) * 58);
    x.fillStyle = '#a33'; x.textAlign = 'center'; x.direction = 'rtl'; x.font = `700 26px ${F}`; x.fillText('سرّي — لا تشارك هذا الملف مع أحد. كل بطاقة تُشحن مرة واحدة، وصلاحيتها سنة من تاريخ التفعيل.', W / 2, 1690);
    x.fillStyle = '#777'; x.font = `400 22px ${F}`; x.fillText(`صفحة ${p + 1} من ${pages} · صدر في ${isoDay(Date.now())}`, W / 2, 1728);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.93));
    out.push({ data: new Uint8Array(await blob.arrayBuffer()), w: W, h: H });
  }
  return pdfFromJpegs(out);
}
function saveBlob(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
async function sCards() {
  const d = await api('GET', '/finance/vouchers'); const AM = [10, 30, 50, 100, 500], isAdmin = me.role === 'admin';
  const cnt = (a, k) => (d.summary.find((x) => x.amount === a && x.st === k) || {}).n || 0;
  const vItem = (v) => `<div class="card" style="margin:8px 0"><div class="row"><b dir="ltr" style="flex:none;font-family:monospace;font-size:17px">${esc(v.serial)}</b><span class="pill ${v.status === 'active' ? 'g' : v.status === 'inactive' ? '' : 'r'}" style="flex:none">${VST[v.status]}</span></div>
    <div class="kv"><span>الفئة</span><b>${money(v.amount)}</b></div>
    <div class="kv"><span>التفعيل</span><b>${v.activated_at ? day(v.activated_at) : 'غير مفعّلة'}</b></div>
    <div class="kv"><span>تنتهي الصلاحية</span><b>${v.expires_at ? day(v.expires_at) : '—'}</b></div>
    ${v.redeemed_at ? `<div class="kv"><span>شُحنت بواسطة</span><b>${esc(v.redeemer || '')} · ${esc(v.redeemer_phone || '')} · ${day(v.redeemed_at)}</b></div>` : ''}${v.note ? `<div class="mut">${esc(v.note)}</div>` : ''}
    <div class="row" style="margin-top:6px">${v.status === 'inactive' ? `<button class="btn sm" data-act="${v.id}">تفعيل (بدء السنة)</button>` : ''}${['inactive', 'active'].includes(v.status) ? `<button class="btn sm line" data-void="${v.id}">إلغاء البطاقة</button>` : ''}</div></div>`;
  view.innerHTML = `${back}<h2 style="margin:8px 0">🎟️ بطاقات شحن الرصيد</h2>
    <div class="card"><h3>🔎 بحث عن بطاقة</h3><input id="vq" inputmode="numeric" placeholder="رقم البطاقة (4 أرقام فأكثر)" dir="ltr" style="text-align:center"><button class="btn block" id="vsr">بحث</button><div id="vres"></div></div>
    <div class="card"><h3>📒 سجل شحن عميل</h3><input id="wl" placeholder="جوال العميل أو اسمه (4 فأكثر)"><button class="btn block" id="wls">عرض السجل</button><div id="wlr"></div></div>
    <div class="card"><h3>إصدار بطاقات جديدة</h3><label>الفئة</label><select id="vam">${AM.map((x) => `<option value="${x}">${x} ر.س</option>`).join('')}</select><label>العدد (حتى 500)</label><input id="vqt" type="number" value="10" min="1" max="500">
      <label style="display:flex;gap:8px;align-items:center;margin:8px 0"><input type="checkbox" id="vact" style="width:auto;margin:0"> فعّلها فور الإصدار (تبدأ صلاحية سنة الآن)</label>
      <button class="btn gold block" id="vgen">إصدار</button><div class="mut" style="margin-top:6px">تُصدَر غير مفعّلة افتراضياً، فلا تعمل إلا بعد تفعيلها عند البيع. صلاحية كل بطاقة سنة من تفعيلها، وتُشحن مرة واحدة بكامل قيمتها.</div><div id="vout"></div></div>
    <div class="card"><h3>المخزون</h3>${AM.map((a) => `<div class="kv" style="display:block"><b>${a} ر.س</b><div class="mut">غير مفعّلة ${cnt(a, 'inactive')} · مفعّلة ${cnt(a, 'active')} · منتهية ${cnt(a, 'expired')} · مستخدمة ${cnt(a, 'redeemed')} · ملغاة ${cnt(a, 'void')}</div>${isAdmin ? `<button class="btn sm line" data-exp="${a}">⬇️ تصدير PDF</button>` : ''}</div>`).join('')}
      ${isAdmin ? `<label>ما يُصدَّر</label><select id="emode"><option value="unused">البطاقات غير المستخدمة (غير مفعّلة + مفعّلة)</option><option value="all">كل البطاقات في هذه الفئة</option></select><div class="mut">التصدير للمشرف العام فقط، ويحتوي رقم البطاقة ورمز الأمان.</div>` : '<div class="mut">التصدير متاح للمشرف العام فقط.</div>'}</div>
    ${d.batches.some((x) => x.inactive > 0) ? `<div class="card"><h3>دفعات تنتظر التفعيل</h3>${d.batches.filter((x) => x.inactive > 0).map((x) => `<div class="kv"><span>${x.amount} ر.س · ${x.inactive} من ${x.total} · ${day(x.created_at)}</span><button class="btn sm" data-bat="${x.batch}">تفعيل الدفعة</button></div>`).join('')}</div>` : ''}`;
  const bindItems = (root) => {
    root.querySelectorAll('[data-act]').forEach((b) => (b.onclick = () => { const n = prompt('ملاحظة (اختياري: لمن بيعت)'); if (n !== null) run(async () => { await api('POST', '/finance/vouchers/activate', { id: b.dataset.act, note: n }); toast('تم التفعيل'); $('#vsr').click(); }, b); }));
    root.querySelectorAll('[data-void]').forEach((b) => (b.onclick = () => { if (confirm('إلغاء هذه البطاقة نهائياً؟')) run(async () => { await api('POST', `/finance/vouchers/${b.dataset.void}/void`); $('#vsr').click(); }, b); }));
  };
  $('#wls').onclick = () => run(async () => {
    const r = await api('GET', `/finance/wallet-log?q=${encodeURIComponent($('#wl').value)}`);
    $('#wlr').innerHTML = r.items.length ? r.items.map((u) => `<div class="card" style="margin:8px 0"><b>${esc(u.name)}</b> <span class="mut">${esc(u.phone)} · رصيده ${money(u.wallet)}</span>${u.txs.map((t) => `<div class="kv" style="align-items:flex-start"><span>${TXL[t.kind] || t.kind}${t.ref ? `<div dir="ltr" style="text-align:right;font-size:12px" class="mut">${esc(t.ref)}</div>` : ''}<div class="mut" style="font-size:12px">${when(t.created_at)}</div></span><b style="color:${t.amount > 0 ? 'var(--ok)' : 'var(--red)'}">${t.amount > 0 ? '+' : ''}${t.amount}</b></div>`).join('') || '<div class="mut">لا عمليات</div>'}</div>`).join('') : '<div class="mut" style="margin-top:8px">لا يوجد عميل بهذا الاسم أو الجوال</div>';
  }, $('#wls'));
  $('#vsr').onclick = () => run(async () => { const r = await api('GET', `/finance/vouchers/search?q=${encodeURIComponent($('#vq').value)}`); $('#vres').innerHTML = r.items.length ? r.items.map(vItem).join('') : '<div class="mut" style="margin-top:8px">لا توجد بطاقة بهذا الرقم</div>'; bindItems($('#vres')); }, $('#vsr'));
  $('#vgen').onclick = () => run(async () => {
    const g = await api('POST', '/finance/vouchers/generate', { amount: Number($('#vam').value), qty: Number($('#vqt').value), activate: $('#vact').checked });
    const cards = g.cards.map((c) => ({ ...c, status: g.activated ? 'active' : 'inactive', expires_at: g.activated ? Date.now() + 365 * 86400e3 : null }));
    $('#vout').innerHTML = `<div class="ok" style="margin-top:8px">أُصدرت ${cards.length} بطاقة فئة ${g.amount} ر.س ${g.activated ? '(مفعّلة)' : '(غير مفعّلة)'}</div>
      <div class="row"><button class="btn sm gold" id="vpdf">⬇️ تنزيل PDF</button>${g.activated ? '' : `<button class="btn sm" id="vbat">تفعيل الدفعة</button>`}</div>`;
    $('#vpdf').onclick = () => run(async () => saveBlob(await cardsPdf(g.amount, cards, 'دفعة جديدة'), `haraj-cards-${g.amount}-${g.batch}.pdf`), $('#vpdf'));
    $('#vbat') && ($('#vbat').onclick = () => run(async () => { await api('POST', '/finance/vouchers/activate', { batch: g.batch }); toast('فُعّلت الدفعة'); sCards(); }, $('#vbat')));
    toast('تم الإصدار');
  }, $('#vgen'));
  document.querySelectorAll('[data-bat]').forEach((b) => (b.onclick = () => { if (confirm('تفعيل كل بطاقات هذه الدفعة وبدء صلاحية سنة؟')) run(async () => { await api('POST', '/finance/vouchers/activate', { batch: b.dataset.bat }); toast('فُعّلت الدفعة'); sCards(); }, b); }));
  document.querySelectorAll('[data-exp]').forEach((b) => (b.onclick = () => run(async () => {
    const amount = Number(b.dataset.exp), mode = $('#emode').value;
    const r = await api('POST', '/admin/vouchers/export', { amount, status: mode });
    if (!r.count) return toast('لا توجد بطاقات للتصدير في هذه الفئة');
    saveBlob(await cardsPdf(amount, r.cards, mode === 'all' ? 'كل البطاقات' : 'غير المستخدمة'), `haraj-cards-${amount}.pdf`); toast(`صُدّرت ${r.count} بطاقة`);
  }, b)));
}
async function sTeam() {
  const d = await api('GET', '/admin/staff');
  view.innerHTML = `${back}<h2 style="margin:8px 0">الفريق</h2>${lst(d.items, (u) => `<div class="card row"><div><b>${esc(u.name)}</b><div class="mut">${esc(u.phone)} · ${{ admin: 'مشرف عام', finance: 'مشرف مالي', support: 'دعم فني' }[u.role]}</div></div>${u.id !== me.id ? `<button class="btn sm red" style="flex:none" data-rm="${u.id}">إزالة</button>` : ''}</div>`)}
    <div class="card"><h3>إضافة عضو</h3><label>الجوال</label><input id="sp" type="tel"><label>الاسم</label><input id="sn"><label>الدور</label><select id="sr"><option value="finance">مشرف مالي</option><option value="support">دعم فني</option><option value="admin">مشرف عام</option></select><button class="btn block" id="sa">إضافة</button></div>`;
  $('#sa').onclick = () => run(async () => { await api('POST', '/admin/staff', { phone: $('#sp').value, name: $('#sn').value, role: $('#sr').value }); sTeam(); }, $('#sa'));
  document.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = () => run(async () => { await api('POST', `/admin/staff/${b.dataset.rm}/remove`); sTeam(); }, b)));
}
async function sBans() {
  const d = await api('GET', '/admin/bans');
  view.innerHTML = `${back}<h2 style="margin:8px 0">الحظر على مستوى الجهاز وعنوان الإنترنت</h2>${lst(d.items, (b) => `<div class="kv"><span>${b.kind === 'ip' ? 'IP' : 'جهاز'}: <span dir="ltr">${esc(b.value.slice(0, 24))}</span></span><b>${esc(b.reason || '')}</b></div>`, 'لا يوجد')}<p class="mut">لفك الحظر ادخل «المستخدمون» ثم «فك الحظر».</p>`;
}

// ---- الراوتر ----
const NAV_USER = [['#/', '🏠', 'الرئيسية'], ['#/past', '🗂️', 'السابقة'], ['#/sell', '🔨', 'بيع', 'sell'], ['#/my', '📦', 'مزاداتي'], ['#/profile', '👤', 'حسابي']];
const NAV_STAFF = [['#/staff', '🧰', 'لوحة التحكم'], ['#/', '🏠', 'المزادات'], ['#/profile', '👤', 'حسابي']];
async function boot() {
  cfg = await api('GET', '/config'); if (!token) return;
  me = await api('GET', '/me');
  $('#bell').hidden = false; $('#bell .dot').hidden = !me.unread_messages; $('#bell').onclick = () => (location.hash = '#/inbox');
  sse?.close();
  sse = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
  const alertU = (t, b, link) => { beep(); toast(`${t}${b ? ' — ' + b : ''}`); if (document.hidden && Notification?.permission === 'granted') try { new Notification(t, { body: b, icon: '/icons/icon-192.png', dir: 'rtl' }); } catch {} };
  sse.addEventListener('message', (e) => { const d = JSON.parse(e.data); $('#bell .dot').hidden = false; alertU(d.title, d.body, d.link); });
  sse.addEventListener('ping', (e) => { const d = JSON.parse(e.data); alertU(d.title, d.body, d.link); if (/#\/a\//.test(location.hash)) {} });
}
async function render() {
  timers.forEach(clearInterval); timers = [];
  if (!token) return guestRoute();
  if (!cfg || !me) await boot().catch(() => {});
  if (!me) return loginView();
  const h = (location.hash || '#/').replace(/^#/, ''), [pathname] = h.split('?');
  const nav = isStaff() ? NAV_STAFF : NAV_USER;
  $('#nav').innerHTML = nav.map(([href, ic, l, c]) => `<a href="${href}" class="${c || ''} ${(href === '#/' ? pathname === '/' : pathname.startsWith(href.slice(1))) ? 'on' : ''}"><b>${ic}</b>${l}</a>`).join('');
  view.innerHTML = '<div class="spinner"></div>';
  let m;
  try {
    if (pathname === '/' || pathname === '') await home();
    else if (pathname === '/past') await past();
    else if ((m = pathname.match(/^\/a\/([\w-]+)$/))) await auctionPage(m[1]);
    else if (pathname === '/sell') await sell();
    else if (pathname === '/my') await mine();
    else if ((m = pathname.match(/^\/o\/([\w-]+)$/))) await orderPage(m[1]);
    else if ((m = pathname.match(/^\/inv\/([\w-]+)$/))) await invoicePage(m[1]);
    else if (pathname === '/inbox') await inbox();
    else if (pathname === '/support') await support();
    else if (pathname === '/wallet') await wallet();
    else if (pathname === '/profile') await profile();
    else if (pathname === '/staff') await staffHome();
    else if (pathname === '/s/verif') await sVerif();
    else if (pathname === '/s/topups') await sTopups();
    else if (pathname === '/s/pay') await sPay();
    else if (pathname === '/s/out') await sOut();
    else if (pathname === '/s/tickets') await sTickets();
    else if (pathname === '/s/auctions') await sAuctions();
    else if (pathname === '/s/users') await sUsers();
    else if (pathname === '/s/contracts') await sContracts();
    else if (pathname === '/s/report') await sReport();
    else if (pathname === '/s/settings') await sSettings();
    else if (pathname === '/s/cards') await sCards();
    else if (pathname === '/s/team') await sTeam();
    else if (pathname === '/s/bans') await sBans();
    else view.innerHTML = '<div class="empty">الصفحة غير موجودة</div>';
  } catch (e) { view.innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
render();
