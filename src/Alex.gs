/*********************************************************
 * Alex.gs — مندوب إسكندرية (شيت "Orders Flow" ← تاب "Alex orders") ← قيد QBO
 *
 * الشيت = مستند صرف نقدية لدفعة أوردرات مع المندوب:
 *   صف الإجماليات: E = إجمالي التحصيل، F = الشحن الإجمالي، G = الصافي (المقدم)
 *   صف العناوين فيه "شحن اجمالي"، وبعده الأوردرات:
 *   A العنوان · B العدد · C صفة الشحنة · D نوع الخدمة · E قيمة الأوردر · F شحن · G مقدم · H رقم الأوردر · I التليفون
 *
 * القيد (الفلوس بتروح الصندوق):
 *   مدين الصندوق                  = إجمالي التحصيل - الشحن
 *   مدين مصروف شحن المندوب        = الشحن
 *   دائن حساب الطلبات النقدية     = قيمة كل أوردر (سطر لكل أوردر). الحساب الذي يودع فيه موصل شوبيفاي الدفع عند الاستلام
 *
 * الترحيل الجزئي: المستخدم يختار طلبات الدفعة ويعدّل رسوم المندوب (رقم واحد للدفعة، لأن الجدول فيه إجمالي واحد
 * مكتوب باليد وعمود الشحن لكل طلب صفر). الطلبات غير المختارة تبقى متاحة، والسيرفر يعيد الحساب من الجدول قبل الترحيل.
 *
 * الأمان: ALEX_DRY_RUN (أي قيمة غير false = تجربة)، GO_LIVE_DATE، ونفس الدفعة مينفعش تترحّل مرتين (ALEX_POSTED).
 *********************************************************/

const ALEX = { POSTED: 'ALEX_POSTED', DRY: 'ALEX_DRY_RUN', HIST: 'ALEX_HIST', HIST_MAX: 30 };

// سجل الصندوق: كل دفعة اترحّلت {d, key, n, total, ship, net, cum (إجمالي اللي دخل الصندوق لحد الدفعة دي), q, o (أرقام الأوردرات)}
function alexHist_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(ALEX.HIST) || '[]'); } catch (e) { return []; }
}
// الطلبات التي رُحّلت من قبل: {رقم الطلب: تاريخ الترحيل}
function alexPostedOrders_() {
  const seen = {};
  alexHist_().forEach(function (h) { String(h.o || '').split(' ').forEach(function (o) { if (o) seen[o] = h.d; }); });
  return seen;
}

function alexDry_() { return dryRun_(ALEX.DRY); }
function alexNum_(v) {
  const s = String(v == null ? '' : v).replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); }).replace(/[,\s]/g, '');
  const n = Number(s);
  return isNaN(n) ? NaN : Math.round(n * 100) / 100;
}

// بيقرا الدفعة الحالية من التاب
function alexReadBatch_() {
  const P = PropertiesService.getScriptProperties();
  const tab = (P.getProperty('ALEX_TAB') || 'Alex orders').trim();
  const sh = SpreadsheetApp.openById(req_('ALEX_SHEET_ID')).getSheetByName(tab);
  if (!sh) throw new Error('الورقة "' + tab + '" غير موجودة في جدول ALEX_SHEET_ID');
  const v = sh.getDataRange().getDisplayValues();

  let head = -1;
  for (let i = 0; i < v.length; i++) {
    if (v[i].some(function (c) { return /شحن\s*اجمالي|شحن\s*إجمالي/.test(c); })) { head = i; break; }
  }
  if (head < 1) throw new Error('لم يُعثر على صف العناوين (الذي يحوي "شحن اجمالي") في الورقة "' + tab + '"');

  const tot = v[head - 1];
  const batch = { tab: tab, total: alexNum_(tot[4]), shipping: alexNum_(tot[5]), net: alexNum_(tot[6]), orders: [] };

  for (let i = head + 1; i < v.length; i++) {
    const r = v[i], no = String(r[7] || '').trim();
    if (!/^#?\d+$/.test(no)) continue;
    const raw = String(r[4] || '').trim(), val = alexNum_(raw);
    batch.orders.push({ row: i + 1, order: no.charAt(0) === '#' ? no : '#' + no, value: isNaN(val) ? 0 : val, bad: isNaN(val) ? raw : '',
      shipping: alexNum_(r[5]) || 0, service: String(r[3] || '').trim(), address: String(r[0] || '').trim() });
  }
  return batch;
}

// مفتاح الدفعة = أرقام الأوردرات مرتبة (نفس الأوردرات = نفس الدفعة)
function alexKey_(batch) {
  const ids = batch.orders.map(function (o) { return o.order; }).sort().join(',');
  const d = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, ids, Utilities.Charset.UTF_8);
  return d.slice(0, 5).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

const alexR2_ = function (n) { return Math.round(n * 100) / 100; };
const alexSum_ = function (orders) { return alexR2_(orders.reduce(function (s, o) { return s + o.value; }, 0)); };

// مشكلات كل طلب على حدة: {رقم الطلب: النص}. لا توقف الدفعة إلا إذا كان الطلب مختارًا
function alexOrderErrors_(b) {
  const err = {}, seen = {};
  b.orders.forEach(function (o) {
    if (o.bad) err[o.order] = 'قيمة الطلب ' + o.order + ' ليست رقمًا: "' + o.bad + '" (الصف ' + o.row + ')';
    if (seen[o.order]) err[o.order] = 'الطلب ' + o.order + ' مكرر في الورقة (الصفان ' + seen[o.order] + ' و' + o.row + ')';
    else seen[o.order] = o.row;
  });
  return err;
}
// مشكلات الورقة كلها: توقف أي دفعة منها، لأن معناها أن صفًا لم يُقرأ
function alexSheetErrors_(b) {
  const sum = alexSum_(b.orders);
  if (!b.orders.length) return ['لا توجد طلبات في الورقة'];
  return !isNaN(b.total) && Math.abs(sum - b.total) > 0.01 ? ['مجموع الطلبات ' + sum + ' لا يساوي إجمالي التحصيل ' + b.total] : [];
}

// الدفعة التي ستُرحَّل. pick = {orders: [أرقام الطلبات], fee: رسوم المندوب, net: الصافي الذي ظهر في الصفحة}.
// من غير pick = كل طلبات الورقة برسومها. المبالغ تُقرأ من الورقة دائمًا، لا من الصفحة.
function alexPlan_(pick) {
  const b = alexReadBatch_(), problems = alexSheetErrors_(b), err = alexOrderErrors_(b), done = alexPostedOrders_();
  let fee = b.shipping;
  if (pick) {
    const want = {}, have = {};
    (Array.isArray(pick.orders) ? pick.orders : []).forEach(function (o) { want[String(o)] = true; });
    b.orders = b.orders.filter(function (o) { have[o.order] = true; return want[o.order]; });
    const gone = Object.keys(want).filter(function (o) { return !have[o]; });
    if (gone.length) problems.push('طلبات لم تعد في الورقة: ' + gone.join('، ') + '. حدّث الصفحة');
    if (!b.orders.length && !gone.length) problems.push('لم تختر أي طلب');
    fee = String(pick.fee == null ? '' : pick.fee).trim() === '' ? NaN : alexNum_(pick.fee);
  }
  b.orders.forEach(function (o) { if (err[o.order] && problems.indexOf(err[o.order]) < 0) problems.push(err[o.order]); });
  const dup = b.orders.filter(function (o) { return done[o.order]; }).map(function (o) { return o.order + ' (' + done[o.order] + ')'; });
  if (dup.length) problems.push('طلبات رُحّلت في دفعة سابقة: ' + dup.join('، '));

  const total = alexSum_(b.orders);
  if (isNaN(fee)) problems.push(pick ? 'رسوم المندوب فارغة أو ليست رقمًا' : 'إجمالي الشحن ليس رقمًا');
  else if (fee < 0) problems.push('رسوم المندوب لا تكون أقل من صفر');
  else if (fee > total) problems.push('رسوم المندوب ' + fee + ' أكبر من التحصيل ' + total);
  const ship = isNaN(fee) ? 0 : fee, net = alexR2_(total - ship);
  if (!pick && !isNaN(b.net) && Math.abs(net - b.net) > 0.01) problems.push('الصافي ' + b.net + ' لا يساوي الإجمالي ناقص الشحن (' + net + ')');
  if (pick && !problems.length && !(Math.abs(Number(pick.net) - net) < 0.005)) {
    problems.push('تغيّرت المبالغ في الورقة منذ أن فتحت الصفحة (الصافي الآن ' + net + '). حدّث الصفحة وراجعها');
  }
  return { b: b, c: { problems: problems, total: total, ship: ship, net: net }, key: alexKey_(b) };
}

function alexBuildJournal_(b, c, key) {
  const cash = req_('QBO_CASH_ACCOUNT_ID'), cod = req_('QBO_COD_ACCOUNT_ID');
  const shipAcc = req_('QBO_ALEX_SHIPPING_ACCOUNT_ID');
  const day = Utilities.formatDate(new Date(), APP.TZ, 'yyyy-MM-dd');
  const label = 'مندوب إسكندرية ' + day + ' (' + b.orders.length + ' طلب)';
  const lines = [];
  const add = function (type, acct, amt, desc) {
    amt = Math.round(Number(amt) * 100) / 100;
    if (!amt) return;
    lines.push({ DetailType: 'JournalEntryLineDetail', Amount: amt, Description: String(desc).substring(0, 400),
      JournalEntryLineDetail: { PostingType: type, AccountRef: { value: String(acct) } } });
  };
  add('Debit', cash, c.net, 'صافي ' + label + ' (صندوق)');
  add('Debit', shipAcc, c.ship, 'شحن ' + label);
  b.orders.forEach(function (o) { add('Credit', cod, o.value, 'تحصيل طلب ' + o.order + ' - مندوب إسكندرية'); });
  return { DocNumber: ('ALX' + day.replace(/-/g, '') + '-' + key).substring(0, 21), TxnDate: day,
    PrivateNote: 'PetFriend Alex rider batch ' + key + ' | ' + b.orders.map(function (o) { return o.order; }).join(' '), Line: lines };
}

/* ---------- اللي بيتشغّل من الكارت ---------- */

function alexPreview(pick) {
  const p = alexPlan_(pick), b = p.b, c = p.c, posted = jsonProp_(ALEX.POSTED, {});
  b.orders.forEach(function (o) { out_('', o.order + ' | ' + o.value + ' | ' + o.service + ' | ' + o.address.substring(0, 40)); });
  out_('', 'إجمالي ' + c.total + ' - شحن ' + c.ship + ' = صافي للصندوق ' + c.net);
  if (posted[p.key]) out_('WARN', 'رُحّلت هذه الدفعة من قبل (QBO ' + posted[p.key] + ')');
  c.problems.forEach(function (x) { out_('WARN', x); });
  return { ok: !c.problems.length && !posted[p.key], orders: b.orders.length, total: c.total, shipping: c.ship, net: c.net, alreadyPosted: !!posted[p.key] };
}

function alexPost(pick) {
  const P = PropertiesService.getScriptProperties();
  const p = alexPlan_(pick), b = p.b, c = p.c, key = p.key, posted = jsonProp_(ALEX.POSTED, {});
  if (posted[key]) throw new Error('رُحّلت هذه الدفعة من قبل (QBO ' + posted[key] + '). احذف الطلبات من الورقة وأدخل الدفعة الجديدة.');
  if (c.problems.length) throw new Error('لن تُرحَّل حتى يُصحَّح الآتي: ' + c.problems.join(' · '));
  const je = alexBuildJournal_(b, c, key);
  if (alexDry_()) { out_('', 'DRY ' + JSON.stringify(je)); return { dry: true, orders: b.orders.length, net: c.net, shipping: c.ship }; }
  needGoLive_(false);
  if (beforeGoLive_(todayCairo_())) throw new Error('قبل تاريخ البدء ' + goLive_());
  const res = qboPost_('journalentry', je);
  posted[key] = String(res.JournalEntry.Id);
  const hist = alexHist_(), prev = hist.length ? Number(hist[hist.length - 1].cum) || 0 : 0;
  hist.push({ d: je.TxnDate, key: key, n: b.orders.length, total: c.total, ship: c.ship, net: c.net,
    cum: Math.round((prev + c.net) * 100) / 100, q: posted[key], o: b.orders.map(function (o) { return o.order; }).join(' ') });
  // معًا في حفظ واحد: السجل هو الذي يمنع ترحيل الطلب نفسه ضمن دفعة أخرى
  const save = {}; save[ALEX.POSTED] = fitJson_(posted); save[ALEX.HIST] = fitJson_(hist.slice(-ALEX.HIST_MAX));
  P.setProperties(save, false);
  return { qboId: res.JournalEntry.Id, orders: b.orders.length, net: c.net, shipping: c.ship };
}

/* ---------- تاب "صندوق إسكندرية" في الواجهة ---------- */
function api_alexBox(t) {
  auth_(t);
  const all = PropertiesService.getScriptProperties().getProperties();
  const out = {
    dry: alexDry_(), goLive: all.GO_LIVE_DATE || '', sheetId: all.ALEX_SHEET_ID || '', tab: (all.ALEX_TAB || 'Alex orders').trim(),
    missing: ['ALEX_SHEET_ID', 'QBO_CASH_ACCOUNT_ID', 'QBO_COD_ACCOUNT_ID', 'QBO_ALEX_SHIPPING_ACCOUNT_ID'].filter(function (k) { return !all[k]; }),
    hist: alexHist_().reverse(), histMax: ALEX.HIST_MAX
  };
  try {
    const b = alexReadBatch_(), err = alexOrderErrors_(b), done = alexPostedOrders_();
    b.orders.forEach(function (o) { o.err = err[o.order] || ''; o.posted = done[o.order] || ''; });
    // رسوم الورقة تخص كل طلباتها، فلا تصلح اقتراحًا بعد ترحيل جزء منها
    out.batch = { orders: b.orders, problems: alexSheetErrors_(b), postedId: jsonProp_(ALEX.POSTED, {})[alexKey_(b)] || '',
      shipping: isNaN(b.shipping) ? '' : b.shipping, total: alexSum_(b.orders), net: alexR2_(alexSum_(b.orders) - (b.shipping || 0)) };
  } catch (e) { out.batchError = e.message; }
  return out;
}

function alexRunPick_(t, fn, pick) {
  auth_(t);
  if (!pick || typeof pick !== 'object') throw new Error('لم تصل الطلبات المختارة. حدّث الصفحة وأعد المحاولة.');
  const r = runLogged_('alex', 'manual', fn.name, function () { return fn(pick); });
  return { id: r.id, status: r.status, error: r.error, summary: r.summary, secs: r.secs, log: r.log, result: resultText_(r.result).substring(0, 20000) };
}
function api_alexPreview(t, pick) { return alexRunPick_(t, alexPreview, pick); }
function api_alexPost(t, pick) { return alexRunPick_(t, alexPost, pick); }
