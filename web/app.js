// حراج — واجهة الجوال (Vanilla JS، RTL). المسارات بالـhash.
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

// ---- الدخول ----
function loginView() {
  $('#nav').innerHTML = ''; $('#bell').hidden = true;
  view.innerHTML = `
    <div class="hero"><h1>حراج 🔨<br>اعرض ما لا تحتاجه بمزاد مباشر</h1><p>جديد ومستعمل داخل مدينتك. زايد، اربح، واستلم بحماية المنصة.</p></div>
    <div class="card" id="lf"><label>رقم الجوال</label><input id="ph" type="tel" inputmode="numeric" placeholder="05xxxxxxxx" autocomplete="tel">
      <button class="btn block" id="go">إرسال رمز التحقق</button><div class="err" id="e"></div></div>
    <p class="mut" style="text-align:center">بالدخول توافق على <a href="/terms.html" style="color:var(--g)">الشروط</a> و<a href="/privacy.html" style="color:var(--g)">الخصوصية</a></p>`;
  $('#go').onclick = () => run(async () => {
    const phone = $('#ph').value;
    const r = await api('POST', '/auth/otp', { phone });
    $('#lf').innerHTML = `<label>رمز التحقق المرسل لجوالك</label><input id="cd" inputmode="numeric" maxlength="6" placeholder="------">${r.new_user ? '<label>اسمك</label><input id="nm" placeholder="الاسم الكامل">' : ''}${r.dev_code ? `<p class="mut">رمز التجربة: <b>${r.dev_code}</b></p>` : ''}<button class="btn block" id="ok">دخول</button><div class="err" id="e"></div>`;
    $('#ok').onclick = () => run(async () => {
      const v = await api('POST', '/auth/verify', { phone, code: $('#cd').value, name: $('#nm')?.value });
      token = v.token; localStorage.token = token; me = v.user; location.hash = '#/'; await boot(); render();
    }, $('#ok'));
  }, $('#go'));
}

// ---- بطاقة مزاد ----
function acard(a) {
  const live = a.is_open ? `<span class="live"><i class="lamp"></i>مفتوح الآن</span>` : a.status === 'sold' ? '<span class="sold">تم البيع</span>' : '<span class="sold" style="background:#777">انتهى</span>';
  return `<a class="ac ${a.is_open ? '' : 'closed'}" href="#/a/${a.id}"><div class="ph" style="background-image:url('${esc(a.photo || '')}')"></div>${live}
    <span class="tag">${a.condition === 'new' ? 'جديد' : 'مستعمل'}</span>
    <div class="bd"><div class="t">${esc(a.title)}</div><div class="pr">${money(a.final_price || a.price)}</div>
    <div class="mt"><span>${a.bids_count} مزايدة</span>${a.is_open ? `<span data-end="${a.end_at}"></span>` : `<span>${esc(a.zone_name)}</span>`}</div></div></a>`;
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
    <span class="pill">${a.condition === 'new' ? 'جديد' : 'مستعمل'}</span> <span class="pill">${esc(a.category_name || '')}</span> <span class="pill">📍 ${esc(a.zone_name)}</span>
    <p style="white-space:pre-wrap">${esc(a.description)}</p>
    <div class="kv"><span>البائع</span><b>${esc(a.seller_name)}</b></div>
    <div class="kv"><span>الشحن</span><b>${a.shipping_by === 'seller' ? 'على البائع' : 'على المشتري'}</b></div>
    <div class="kv"><span>سعر البداية</span><b>${money(a.start_price)}</b></div></div>
    <div class="card" id="live"></div><div class="card" id="act"></div><div class="card"><h3 style="margin-bottom:6px">المزايدات</h3><div id="bids"></div></div>
    <p style="text-align:center"><a href="#" id="rep" class="mut">🚩 الإبلاغ عن مزاد وهمي أو مخالف</a></p>`;
  const paint = () => {
    const open = a.is_open;
    $('#live').innerHTML = `<div class="row"><div><div class="mut">${a.bids_count ? 'السعر الحالي' : 'يبدأ من'}</div><div class="big">${money(a.price)}</div></div>
      <div style="text-align:left">${open ? `<span class="live" style="position:static;display:inline-flex;margin-bottom:6px"><i class="lamp"></i>مفتوح الآن</span><br><span class="timer" data-end="${a.end_at}"></span>` : `<span class="pill ${a.status === 'sold' ? 'r' : ''}">${a.status === 'sold' ? 'تم البيع' : a.status === 'no_sale' ? 'انتهى بلا مزايدات' : 'مغلق'}</span>`}</div></div>`;
    $('#bids').innerHTML = a.bids.length ? a.bids.map((b) => `<div class="bidrow ${b.rank === 1 ? 'top' : ''} ${b.mine ? 'me' : ''}"><span>${b.rank === 1 ? '🏆 ' : ''}${esc(b.label)}</span><span>${money(b.amount)}</span></div>`).join('') : '<div class="mut">لا توجد مزايدات بعد</div>';
    const s2 = [a.is_open, a.entered, a.bids_left, a.next_min, a.is_top, a.status].join('|');
    if (s2 === sig) return; sig = s2;
    let h = '';
    if (a.is_seller) h = `<div class="mut">هذا مزادك. ${a.is_open && !a.bids_count ? '<button class="btn red sm" id="cx">إلغاء المزاد</button>' : ''}</div>${a.order ? `<a class="btn block" href="#/o/${a.order.id}">متابعة الطلب</a>` : ''}`;
    else if (a.is_winner) h = `<div style="text-align:center"><div style="font-size:42px">🎉</div><b>ثبت عليك المزاد بمبلغ ${money(a.final_price)}</b></div><a class="btn gold block" style="margin-top:10px" href="#/o/${a.order.id}">إتمام الدفع ومتابعة الطلب</a>`;
    else if (!a.is_open) h = '<div class="mut" style="text-align:center">انتهى هذا المزاد</div>';
    else if (!a.entered) h = `<button class="btn gold block" id="enter">ادخل المزاد وزايد</button><p class="mut" style="text-align:center">${a.has_package ? 'دخولك مجاني بباقتك 🎟️' : `رسوم الدخول (عمولة صالة المزاد) ${money(a.entry_fee)} — تحق لك ${a.max_bids} مزايدات`}</p>`;
    else if (a.is_top) h = `<div style="text-align:center"><b style="color:var(--g)">✅ مزايدتك هي الأعلى حالياً</b><div class="mut">المزايدات المتبقية: ${a.bids_left} من ${a.max_bids}</div></div>`;
    else if (a.bids_left <= 0) h = '<div class="err" style="text-align:center">استنفدت مزايداتك في هذا المزاد</div>';
    else h = `<label>مزايدتك (الحد الأدنى ${money(a.next_min)})</label><input id="amt" type="number" inputmode="numeric" value="${a.next_min}" min="${a.next_min}">
      <div class="row" style="margin-bottom:10px">${[0, 10, 50, 100].map((x) => `<button class="btn line sm" data-add="${x}">${x ? '+' + x : 'الأدنى'}</button>`).join('')}</div>
      <button class="btn gold block" id="bid">زايد الآن</button><p class="mut" style="text-align:center">المزايدات المتبقية: ${a.bids_left} من ${a.max_bids}</p>`;
    $('#act').innerHTML = h;
    $('#cx') && ($('#cx').onclick = () => run(async () => { await api('POST', `/auctions/${id}/cancel`); location.hash = '#/my'; }));
    document.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => { $('#amt').value = a.next_min + Number(b.dataset.add); }));
    $('#bid') && ($('#bid').onclick = () => run(async () => {
      a = await api('POST', `/auctions/${id}/bid`, { amount: Number($('#amt').value) }); skew = a.server_now - Date.now(); toast('تمت مزايدتك ✔'); sig = ''; paint();
    }, $('#bid')));
    $('#enter') && ($('#enter').onclick = () => {
      const m = modal(`<h3>شروط الدخول</h3><p>الشحن في هذا المزاد <b>${a.shipping_by === 'seller' ? 'على البائع' : 'على المشتري'}</b>.</p>
        <p class="mut">${a.has_package ? 'دخولك مجاني بباقتك.' : `سيُخصم ${money(a.entry_fee)} من محفظتك (غير مستردة).`} إن ثبت عليك المزاد فعليك الدفع خلال ${cfg.pay_hours} ساعة.</p>
        <div class="row"><button class="btn" id="yes">موافق</button><button class="btn line" id="no">لا أوافق</button></div>`);
      $('#no', m).onclick = () => m.remove();
      $('#yes', m).onclick = () => run(async () => {
        try { await api('POST', `/auctions/${id}/enter`, { accept_shipping: true }); m.remove(); a = await api('GET', `/auctions/${id}`); sig = ''; paint(); }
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
  view.innerHTML = `<h2 style="margin-bottom:10px">🔨 عرض سلعة للمزاد</h2><div class="card">
    <label>عنوان السلعة</label><input id="t" maxlength="80" placeholder="مثال: شاشة تلفزيون 55 بوصة">
    <label>الوصف والحالة</label><textarea id="d" rows="4" maxlength="1500" placeholder="اذكر الحالة والعيوب إن وجدت"></textarea>
    <div class="grid"><div><label>التصنيف</label><select id="c">${cfg.categories.map((c) => `<option value="${c.id}">${c.icon} ${c.name}</option>`).join('')}</select></div>
    <div><label>الحالة</label><select id="cn"><option value="used">مستعمل</option><option value="new">جديد</option></select></div></div>
    <label>سعر بداية المزاد (ر.س) — هو أقل سعر</label><input id="p" type="number" inputmode="numeric" min="1">
    <label>مدة المزاد (دقيقة) من ${cfg.min_minutes} إلى ${cfg.max_minutes}</label><input id="m" type="number" inputmode="numeric" value="${cfg.default_minutes}" min="${cfg.min_minutes}" max="${cfg.max_minutes}">
    <label>الشحن على</label><select id="sh"><option value="buyer">المشتري</option><option value="seller">البائع (أنا)</option></select>
    <label>الصور (حتى 5)</label><div class="photos" id="ph"></div><div class="err" id="e"></div>
    <button class="btn gold block" id="pub" style="margin-top:12px">نشر المزاد</button></div>`;
  const paintPh = () => { $('#ph').innerHTML = photos.map((u) => `<div class="pp" style="background-image:url('${u}')"></div>`).join('') + (photos.length < 5 ? '<div class="pp add" id="addph">+</div>' : ''); $('#addph') && ($('#addph').onclick = () => run(async () => { photos.push(await pickImage('public')); paintPh(); })); };
  paintPh();
  $('#pub').onclick = () => run(async () => {
    const r = await api('POST', '/auctions', { title: $('#t').value, description: $('#d').value, category_id: $('#c').value, condition: $('#cn').value, start_price: Number($('#p').value), duration_min: Number($('#m').value), shipping_by: $('#sh').value, photos });
    toast('نُشر مزادك'); location.hash = `#/a/${r.id}`;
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
async function orderPage(id) {
  const o = await api('GET', `/orders/${id}`);
  const cur = { pending_payment: 1, payment_review: 1, paid: 2, shipped: 3, received: 4, released: 5 }[o.status] ?? 0;
  const steps = ['ثبت المزاد', 'الدفع', 'الشحن', 'الاستلام', 'تحويل المبلغ'];
  let act = '';
  if (o.me === 'buyer' && o.status === 'pending_payment') act = `<div class="card"><h3>ادفع قيمة المزاد</h3><p>المبلغ: <b>${money(o.price)}</b> — المهلة حتى ${when(o.pay_due_at)}</p><pre class="mut" style="white-space:pre-wrap;font-family:inherit">${esc(o.bank_info || 'بيانات التحويل ستظهر هنا')}</pre>
    <label>رقم الحوالة</label><input id="ref"><div class="photos" id="pp"></div><button class="btn block" id="pay" style="margin-top:10px">تم الدفع — إرسال للمراجعة</button></div>`;
  else if (o.me === 'buyer' && o.status === 'payment_review') act = '<div class="card">⏳ بيانات حوالتك قيد المراجعة من المشرف المالي.</div>';
  else if (o.me === 'seller' && o.status === 'pending_payment') act = '<div class="card">⏳ بانتظار دفع المشتري.</div>';
  else if (o.me === 'seller' && o.status === 'payment_review') act = '<div class="card">⏳ المنصة تراجع دفع المشتري.</div>';
  else if (o.me === 'seller' && o.status === 'paid') act = `<div class="card"><h3>اشحن السلعة</h3><p class="mut">المبلغ محفوظ لدى المنصة. ${o.shipping_by === 'seller' ? 'الشحن عليك.' : 'الشحن على المشتري: سلّمها لشركة الشحن التي يحددها.'}</p><label>شركة الشحن</label><input id="car"><label>رقم البوليصة</label><input id="wb"><label>موعد الوصول المتوقع</label><input id="eta" placeholder="مثال: بعد يومين"><button class="btn block" id="ship">تأكيد الشحن</button></div>`;
  else if (o.me === 'buyer' && o.status === 'paid') act = '<div class="card">✅ تم تأكيد دفعك. بانتظار شحن البائع.</div>';
  else if (o.me === 'buyer' && o.status === 'shipped') act = `<div class="card"><h3>استلمت السلعة؟</h3><p class="mut">صوّر السلعة بعد وصولها ثم أغلق الطلب. إن وجدت مشكلة تواصل مع الدعم قبل الإغلاق.</p><div class="photos" id="pp"></div><label>ملاحظة (اختياري)</label><input id="nt"><button class="btn block" id="rcv">تم الاستلام وإغلاق الطلب</button></div>`;
  else if (o.status === 'received') act = `<div class="card">📦 تم الاستلام. ${o.me === 'seller' ? `سيُحوَّل مبلغك (${money(o.payout)}) بعد ${day(o.release_at)}.` : 'سيُحوَّل المبلغ للبائع بعد مدة الحماية.'}</div>`;
  else if (o.status === 'released') act = `<div class="card">💸 حُوّل المبلغ بتاريخ ${day(o.released_at)}.</div>`;
  else if (o.status === 'defaulted') act = '<div class="card err">لم يُدفع المبلغ في المهلة وأُلغي الطلب.</div>';
  view.innerHTML = `<a href="#/my" class="mut">← طلباتي</a><div class="card" style="margin-top:8px"><div class="row"><b>${esc(o.title)}</b><span class="pill g" style="flex:none">${ST[o.status]}</span></div>
    <div class="steps">${steps.map((s, i) => `<div class="${i < cur ? 'done' : i === cur ? 'cur' : ''}">${s}</div>`).join('')}</div>
    <div class="kv"><span>القيمة</span><b>${money(o.price)}</b></div>
    ${o.me !== 'buyer' && o.me !== undefined ? `<div class="kv"><span>عمولة المنصة</span><b>${money(o.commission || 0)}</b></div><div class="kv"><span>صافي البائع</span><b>${money(o.payout || 0)}</b></div>` : ''}
    ${o.carrier ? `<div class="kv"><span>الشحن</span><b>${esc(o.carrier)} · بوليصة ${esc(o.waybill)} · ${esc(o.eta)}</b></div>` : ''}
    ${o.contact ? `<div class="kv"><span>التواصل</span><b>${esc(o.contact.name)} · <a href="tel:${esc(o.contact.phone)}" style="color:var(--g)">${esc(o.contact.phone)}</a></b></div>` : ''}
    ${o.receive_photo ? privImg(o.receive_photo) : ''}${o.pay_photo && o.me === 'staff' ? privImg(o.pay_photo) : ''}</div>${act}
    ${o.invoices.map((i) => `<a class="btn line block" style="margin-bottom:8px" href="#/inv/${i.id}">🧾 فاتورة ${i.kind === 'buy' ? 'الشراء' : 'البيع'} ${esc(i.no)}</a>`).join('')}
    <a class="btn line block" href="#/support?order=${o.id}">💬 تواصل مع الدعم بخصوص الطلب</a>`;
  const ph = []; const paintPh = () => { const el = $('#pp'); if (!el) return; el.innerHTML = ph.map((u) => `<img data-priv="${u}" class="pp" style="width:76px;height:76px;border-radius:12px;object-fit:cover" alt="">`).join('') + (ph.length < 1 ? '<div class="pp add" id="adp">📷</div>' : ''); hydrate(el); $('#adp') && ($('#adp').onclick = () => run(async () => { ph.push(await pickImage('private')); paintPh(); })); };
  paintPh();
  $('#pay') && ($('#pay').onclick = () => run(async () => { await api('POST', `/orders/${id}/pay`, { ref: $('#ref').value, photo: ph[0] }); toast('أُرسلت للمراجعة'); orderPage(id); }, $('#pay')));
  $('#ship') && ($('#ship').onclick = () => run(async () => { await api('POST', `/orders/${id}/ship`, { carrier: $('#car').value, waybill: $('#wb').value, eta: $('#eta').value }); toast('تم تأكيد الشحن'); orderPage(id); }, $('#ship')));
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
  const m = modal(`<h3>ادفع ${money(amount)}</h3><div class="mysr-form"></div><p class="mut" style="text-align:center">مدى · Visa · Mastercard · Apple Pay</p>`);
  window.Moyasar.init({
    element: '.mysr-form', amount: p.amount_halalas, currency: 'SAR', description: 'شحن محفظة حراج', publishable_api_key: pc.publishable_key,
    callback_url: p.callback_url, methods: ['creditcard', 'applepay'], supported_networks: ['mada', 'visa', 'mastercard'],
    apple_pay: { country: 'SA', label: 'حراج', validate_merchant_url: 'https://api.moyasar.com/v1/applepay/initiate' },
  });
}
async function wallet() {
  const d = await api('GET', '/wallet'); let photo = null;
  const pc = await api('GET', '/pay/config');
  const res = new URLSearchParams(location.hash.split('?')[1] || '').get('pay');
  if (res) { toast(res === 'ok' ? 'تم شحن رصيدك ✔' : 'لم تكتمل عملية الدفع'); history.replaceState(null, '', '#/wallet'); }
  view.innerHTML = `<h2 style="margin-bottom:10px">💰 محفظتي</h2><div class="card"><div class="mut">الرصيد</div><div class="big">${money(d.balance)}</div>
    <div class="mut">يُستخدم لرسوم دخول المزادات (${money(cfg.entry_fee)}) والباقة (${money(cfg.package_fee)}).</div></div>
    ${pc.mode !== 'manual' ? `<div class="card"><h3>⚡ شحن فوري</h3>${pc.mode === 'sim' ? '<div class="pill r">وضع تجريبي — لا أموال حقيقية</div>' : '<div class="mut">مدى · Visa · Mastercard · Apple Pay</div>'}
      <div class="row" style="margin:10px 0">${[50, 100, 200, 500].map((x) => `<button class="btn line sm" data-q="${x}">${x}</button>`).join('')}</div>
      <input id="pa" type="number" inputmode="numeric" placeholder="أو اكتب المبلغ (من ${pc.min} إلى ${pc.max})"><button class="btn gold block" id="payb">ادفع الآن</button></div>` : ''}
    <div class="card"><h3>${pc.mode !== 'manual' ? 'أو' : ''} شحن بالتحويل البنكي</h3><pre class="mut" style="white-space:pre-wrap;font-family:inherit">${esc(cfg.bank_info || 'حوّل المبلغ لحساب المنصة ثم أرسل بيانات الحوالة')}</pre>
    <label>المبلغ</label><input id="am" type="number" inputmode="numeric"><label>رقم الحوالة</label><input id="rf"><div class="photos" id="pp"></div><button class="btn block" id="tp" style="margin-top:10px">إرسال طلب الشحن</button></div>
    ${d.topups.length ? `<div class="card"><h3>طلبات الشحن</h3>${d.topups.map((t) => `<div class="kv"><span>${money(t.amount)} · ${day(t.created_at)}</span><b>${{ pending: 'قيد المراجعة', approved: 'تم', rejected: 'مرفوض: ' + esc(t.reject_reason) }[t.status]}</b></div>`).join('')}</div>` : ''}
    ${d.txs.length ? `<div class="card"><h3>الحركات</h3>${d.txs.map((t) => `<div class="kv"><span>${{ topup: 'شحن', entry_fee: 'رسوم دخول مزاد', package: 'باقة' }[t.kind]} · ${day(t.created_at)}</span><b style="color:${t.amount > 0 ? 'var(--ok)' : 'var(--red)'}">${t.amount > 0 ? '+' : ''}${t.amount}</b></div>`).join('')}</div>` : ''}`;
  const paintPh = () => { $('#pp').innerHTML = photo ? `<img data-priv="${photo}" style="width:76px;height:76px;border-radius:12px;object-fit:cover" alt="">` : '<div class="pp add" id="adp">📷</div>'; hydrate($('#pp')); $('#adp') && ($('#adp').onclick = () => run(async () => { photo = await pickImage('private'); paintPh(); })); };
  paintPh();
  document.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => { $('#pa').value = b.dataset.q; }));
  $('#payb') && ($('#payb').onclick = () => run(() => startPay(Number($('#pa').value), pc), $('#payb')));
  $('#tp').onclick = () => run(async () => { await api('POST', '/wallet/topup', { amount: Number($('#am').value), ref: $('#rf').value, photo }); toast('أُرسل الطلب للمراجعة'); wallet(); }, $('#tp'));
}

// ---- حسابي ----
const VL = { none: 'غير موثّق', pending: 'قيد المراجعة', approved: 'موثّق ✅', rejected: 'مرفوض' };
async function profile() {
  me = await api('GET', '/me');
  const verBox = (kind, label, why) => {
    const v = me.verified[kind];
    return `<div class="card"><div class="row"><b>توثيق ${label}</b><span class="pill ${v.status === 'approved' ? 'g' : ''}" style="flex:none">${VL[v.status]}</span></div><div class="mut">${why}</div>
      ${v.status === 'rejected' ? `<div class="err">سبب الرفض: ${esc(v.reason)}</div>` : ''}
      ${v.status === 'none' || v.status === 'rejected' ? `<label>رقم الهوية / الإقامة</label><input data-id="${kind}" inputmode="numeric" maxlength="10"><div class="photos" data-ph="${kind}"></div><button class="btn sm" data-sub="${kind}" style="margin-top:8px">إرسال للتوثيق</button>` : ''}</div>`;
  };
  view.innerHTML = `<div class="card"><h2>${esc(me.name)}</h2><div class="mut">${esc(me.phone)} ${me.role !== 'user' ? `· <span class="pill g">${{ admin: 'مشرف عام', finance: 'مشرف مالي', support: 'دعم فني' }[me.role]}</span>` : ''}</div>
      ${me.zone ? `<div class="mut">📍 نطاق ${esc(me.zone.name)}</div>` : ''}<button class="btn line sm" id="loc" style="margin-top:8px">📍 تحديث موقعي</button></div>
    ${me.role === 'user' ? `<div class="card"><div class="row"><div><div class="mut">رصيد المحفظة</div><div class="big" style="font-size:26px">${money(me.wallet)}</div></div><a class="btn sm gold" href="#/wallet" style="flex:none">شحن الرصيد</a></div>
      <hr style="border:0;border-top:1px dashed var(--line)"><b>🎟️ باقة الدخول المفتوح</b><div class="mut">${me.package_until ? `فعّالة حتى ${day(me.package_until)} — دخول مجاني لكل المزادات` : `ادخل كل المزادات بدون رسوم لكل مزاد لمدة ${cfg.package_days} يوماً`}</div>
      <button class="btn sm" id="pkg" style="margin-top:8px">${me.package_until ? 'تمديد' : 'اشتراك'} بـ ${money(cfg.package_fee)}</button></div>
      ${verBox('bidder', 'المزايد', 'مطلوب للدخول للمزادات والمزايدة.')}${verBox('seller', 'البائع', 'مطلوب لعرض السلع للبيع.')}
      <div class="card"><label>رقم الآيبان (لاستلام قيمة مبيعاتك)</label><input id="ib" value="${esc(me.iban)}" placeholder="SA…" dir="ltr"><button class="btn sm" id="sib">حفظ</button></div>` : ''}
    <div class="card"><label>اسمك</label><input id="nm" value="${esc(me.name)}"><button class="btn sm" id="snm">حفظ الاسم</button></div>
    <div class="card"><b>🔔 إشعارات الجوال</b><div class="mut" id="pst"></div><button class="btn sm" id="push" style="margin-top:6px">تفعيل الإشعارات</button>
      <div class="mut" style="margin-top:6px">على الآيفون: أضف التطبيق للشاشة الرئيسية أولاً (مشاركة ← إضافة للشاشة الرئيسية).</div></div>
    <a class="btn line block" style="margin-bottom:8px" href="#/support">💬 الدعم الفني</a>
    <button class="btn red block" id="out">تسجيل الخروج</button>`;
  $('#loc').onclick = locate;
  $('#pkg') && ($('#pkg').onclick = () => run(async () => { await api('POST', '/package/buy'); toast('تم تفعيل الباقة'); profile(); }, $('#pkg')));
  $('#sib') && ($('#sib').onclick = () => run(async () => { await api('PATCH', '/me', { iban: $('#ib').value }); toast('تم الحفظ'); }, $('#sib')));
  $('#snm').onclick = () => run(async () => { await api('PATCH', '/me', { name: $('#nm').value }); toast('تم الحفظ'); }, $('#snm'));
  $('#out').onclick = logout;
  const photos = {};
  document.querySelectorAll('[data-ph]').forEach((el) => { const k = el.dataset.ph; const paint = () => { el.innerHTML = photos[k] ? `<img data-priv="${photos[k]}" style="width:76px;height:76px;border-radius:12px;object-fit:cover" alt="">` : '<div class="pp add">📷</div>'; hydrate(el); el.firstElementChild.onclick = () => run(async () => { photos[k] = await pickImage('private'); paint(); }); }; paint(); });
  document.querySelectorAll('[data-sub]').forEach((b) => (b.onclick = () => run(async () => { const k = b.dataset.sub; await api('POST', '/verifications', { kind: k, id_number: $(`[data-id=${k}]`).value, id_photo: photos[k] }); toast('أُرسل للتوثيق'); profile(); }, b)));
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
  if (r === 'admin' || r === 'support') t.push(tile('#/s/verif', '🪪', 'طلبات التوثيق', o.pending_verifications), tile('#/s/tickets', '💬', 'الدعم والبلاغات', o.open_tickets), tile('#/s/users', '👥', 'المستخدمون والحظر'));
  if (r === 'admin' || r === 'finance') t.push(tile('#/s/topups', '💳', 'شحن المحافظ', o.pending_topups), tile('#/s/pay', '🧾', 'مراجعة الدفع', o.payments_review), tile('#/s/out', '💸', 'تحويل للبائعين', o.to_release), tile('#/s/report', '📊', 'التقارير المالية'));
  if (r === 'finance') t.push(tile('#/s/tickets', '📦', 'إيصالات الاستلام', o.open_tickets));
  if (r === 'admin') t.push(tile('#/s/settings', '⚙️', 'الإعدادات والنطاقات'), tile('#/s/team', '🧑‍💼', 'الفريق'), tile('#/s/bans', '⛔', 'المحظورون'));
  view.innerHTML = `<h2 style="margin-bottom:10px">لوحة التحكم</h2><div class="grid" style="margin-bottom:12px"><div class="card" style="margin:0"><div class="mut">مزادات مفتوحة</div><div class="big">${o.open_auctions}</div></div><div class="card" style="margin:0"><div class="mut">المستخدمون</div><div class="big">${o.users}</div></div></div><div class="grid">${t.join('')}</div>`;
}
const back = '<a href="#/staff" class="mut">← لوحة التحكم</a>';
async function sVerif() {
  const d = await api('GET', '/staff/verifications');
  view.innerHTML = `${back}<h2 style="margin:8px 0">طلبات التوثيق</h2>${lst(d.items, (v) => `<div class="card"><b>${esc(v.name)}</b> <span class="pill">${v.kind === 'seller' ? 'بائع' : 'مزايد'}</span><div class="mut">${esc(v.phone)} · هوية ${esc(v.id_number)}</div>${privImg(v.id_photo)}<div class="row" style="margin-top:8px"><button class="btn sm" data-ok="${v.id}">قبول</button><button class="btn sm red" data-no="${v.id}">رفض</button></div></div>`)}`;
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
  view.innerHTML = `${back}<h2 style="margin:8px 0">مراجعة دفع المشترين</h2>${lst(d.items, (o) => `<div class="card"><b>${esc(o.title)}</b><div class="big" style="font-size:24px">${money(o.price)}</div><div class="mut">المشتري: ${esc(o.buyer_name)} · حوالة: ${esc(o.pay_ref)}</div>${privImg(o.pay_photo)}<div class="row" style="margin-top:8px"><button class="btn sm" data-ok="${o.id}">تأكيد وصول المبلغ</button><button class="btn sm red" data-no="${o.id}">لم يصل</button></div></div>`)}`;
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
async function sUsers(q = '') {
  const d = await api('GET', `/admin/users?q=${encodeURIComponent(q)}`);
  view.innerHTML = `${back}<h2 style="margin:8px 0">المستخدمون</h2><input id="q" placeholder="بحث بالاسم أو الجوال" value="${esc(q)}"><button class="btn sm" id="sq">بحث</button><div style="height:10px"></div>${lst(d.items, (u) => `<div class="card"><div class="row"><b>${esc(u.name)}</b><span class="pill ${u.active ? 'g' : 'r'}" style="flex:none">${u.active ? 'نشط' : 'محظور'}</span></div><div class="mut">${esc(u.phone)} · مخالفات ${u.violations} · محفظة ${money(u.wallet)}</div>${u.ban_reason ? `<div class="err">${esc(u.ban_reason)}</div>` : ''}
    ${u.role === 'user' ? (u.active ? `<button class="btn sm red" data-ban="${u.id}">حظر الحساب والجهاز</button>` : me.role === 'admin' ? `<button class="btn sm" data-un="${u.id}">فك الحظر</button>` : '') : '<span class="pill">إداري</span>'}</div>`)}`;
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
  const d = await api('GET', '/admin/settings'); const s = d.settings;
  const F = [['entry_fee', 'رسوم دخول المزاد (ر.س) — عمولة الصالة'], ['package_fee', 'سعر الباقة المفتوحة (ر.س)'], ['package_days', 'مدة الباقة (أيام)'], ['max_bids', 'عدد المزايدات لكل مزايد في المزاد'], ['min_minutes', 'أقل مدة مزاد (دقيقة)'], ['max_minutes', 'أطول مدة مزاد (دقيقة)'], ['default_minutes', 'المدة الافتراضية (دقيقة)'], ['min_increment', 'أقل زيادة بين المزايدات (ر.س)'], ['pay_hours', 'مهلة الدفع بعد ثبوت المزاد (ساعة)'], ['hold_days', 'مدة احتجاز المبلغ بعد الاستلام (أيام عمل)'], ['commission_pct', 'عمولة المنصة على البيع (%)'], ['vat_pct', 'ضريبة القيمة المضافة (%)'], ['violations_ban', 'مخالفات عدم الدفع قبل الإيقاف']];
  view.innerHTML = `${back}<h2 style="margin:8px 0">الإعدادات</h2><div class="card">${F.map(([k, l]) => `<label>${l}</label><input data-k="${k}" type="number" step="any" value="${s[k]}">`).join('')}
    <label>بيانات الحساب البنكي للمنصة (تظهر للمشترين)</label><textarea data-k="bank_info" rows="3">${esc(s.bank_info)}</textarea>
    <label>اسم المنشأة في الفاتورة</label><input data-k="invoice_name" value="${esc(s.invoice_name)}"><label>الرقم الضريبي</label><input data-k="invoice_vat_no" value="${esc(s.invoice_vat_no)}"><label>العنوان</label><input data-k="invoice_address" value="${esc(s.invoice_address)}">
    <button class="btn block" id="sv">حفظ الإعدادات</button></div>
    <div class="card"><h3>نطاق كل مدينة (كم)</h3><div class="mut">المزاد يراه سكان المدينة داخل هذا النطاق فقط.</div>${d.zones.map((z) => `<div class="row" style="margin-top:6px"><span>${esc(z.name)}</span><input data-z="${z.id}" type="number" value="${z.radius_km}" style="margin:0"></div>`).join('')}<button class="btn block" id="sz" style="margin-top:10px">حفظ النطاقات</button></div>`;
  const bots = await api('GET', '/admin/bots');
  view.insertAdjacentHTML('beforeend', `<div class="card"><h3>🤖 بوتات المزايدة التجريبية</h3><div class="mut">عند تشغيلها تزايد حسابات تجريبية على أي مزاد تفتحه، وتفوز وتدفع وتستلم تلقائياً لتجرّب كل المراحل. <b>أوقفها واحذفها قبل الإطلاق الحقيقي.</b></div>
    <div class="kv"><span>الحالة</span><b>${bots.enabled ? '🟢 تعمل' : '⚪ متوقفة'}</b></div><div class="kv"><span>عدد الحسابات التجريبية</span><b>${bots.count}</b></div>
    <div class="row" style="margin-top:10px"><button class="btn sm ${bots.enabled ? 'red' : ''}" id="botT">${bots.enabled ? 'إيقاف البوتات' : 'تشغيل البوتات'}</button><button class="btn sm line" id="botD">حذف كل البوتات</button></div></div>`);
  $('#botT').onclick = () => run(async () => { await api('POST', '/admin/bots', { enabled: !bots.enabled }); sSettings(); }, $('#botT'));
  $('#botD').onclick = () => { if (confirm('سيُوقَف البوتات وتُحذف حساباتها ومزايداتها وطلباتها. متأكد؟')) run(async () => { await api('POST', '/admin/bots/delete'); toast('حُذفت البوتات'); sSettings(); }); };
  $('#sv').onclick = () => run(async () => { const b = {}; document.querySelectorAll('[data-k]').forEach((i) => (b[i.dataset.k] = i.tagName === 'TEXTAREA' || ['bank_info', 'invoice_name', 'invoice_vat_no', 'invoice_address'].includes(i.dataset.k) ? i.value : Number(i.value))); await api('POST', '/admin/settings', b); cfg = await api('GET', '/config'); toast('حُفظت الإعدادات'); }, $('#sv'));
  $('#sz').onclick = () => run(async () => { for (const i of document.querySelectorAll('[data-z]')) await api('POST', `/admin/zones/${i.dataset.z}`, { radius_km: Number(i.value) }); toast('حُفظت النطاقات'); }, $('#sz'));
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
  if (!token) return loginView();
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
    else if (pathname === '/s/users') await sUsers();
    else if (pathname === '/s/report') await sReport();
    else if (pathname === '/s/settings') await sSettings();
    else if (pathname === '/s/team') await sTeam();
    else if (pathname === '/s/bans') await sBans();
    else view.innerHTML = '<div class="empty">الصفحة غير موجودة</div>';
  } catch (e) { view.innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
render();
