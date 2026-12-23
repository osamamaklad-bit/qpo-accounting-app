/*********************************************************
 * Cash.gs — الخزنة اليومية وحساب الشركاء ← قيود QBO
 *
 * مصروف يومي:   مدين حساب نوع المصروف      / دائن الصندوق
 * مسحوبات شريك: مدين حساب الشريك            / دائن الصندوق أو البنك
 * إيداع شريك:   مدين الصندوق أو البنك       / دائن حساب الشريك
 * فرق العدّ:     عجز: مدين حساب فروق الخزنة / دائن الصندوق، والزيادة بالعكس
 *
 * أنواع المصروف والشركاء (الاسم + الحساب) متخزنين في Script Property اسمها CASH_SETUP، مش في الكود، عشان الريبو عام.
 * حساب الشريك اختيار صاحب الشغل (مسحوبات أو قرض)، والكود مش بيفترض نوعه.
 *
 * الأمان: CASH_DRY_RUN (أي قيمة غير false = تجربة)، GO_LIVE_DATE، ورقم طلب فريد لكل حركة:
 * إعادة نفس الطلب (الرد ضاع مثلًا) بترجع لنفس القيد.
 *********************************************************/

const CASH = { SETUP: 'CASH_SETUP', LOG: 'CASH_LOG', COUNTS: 'CASH_COUNTS', DRY: 'CASH_DRY_RUN', MAX: 60, BACK_DAYS: 60 };
const CASH_CATS = ['كهرباء ومياه', 'تغليف', 'نقل', 'نظافة', 'مصاريف تانية'];

function jsonProp_(key, def) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || '') || def; } catch (e) { return def; }
}
function cashSetup_() {
  return jsonProp_(CASH.SETUP, { cats: CASH_CATS.map(function (n, i) { return { id: 'c' + (i + 1), name: n, acc: '' }; }), partners: [] });
}

/* ---------- قراية من QBO (مشتركة مع الموردين وفحص الحسابات) ---------- */
function qboAll_(entity, where) {
  const out = [];
  for (let start = 1; start < 20001; start += 1000) {
    const q = 'select * from ' + entity + (where ? ' where ' + where : '') + ' startposition ' + start + ' maxresults 1000';
    const r = UrlFetchApp.fetch('https://quickbooks.api.intuit.com/v3/company/' + req_('QBO_REALM_ID') + '/query?minorversion=70&query=' + encodeURIComponent(q), {
      headers: { Authorization: 'Bearer ' + getQboToken_(), Accept: 'application/json' }, muteHttpExceptions: true
    });
    if (r.getResponseCode() >= 300) throw new Error('QBO ' + r.getResponseCode() + ': ' + r.getContentText().substring(0, 300));
    const page = (JSON.parse(r.getContentText()).QueryResponse || {})[entity] || [];
    page.forEach(function (x) { out.push(x); });
    if (page.length < 1000) break;
  }
  return out;
}
function qboBalance_(accId) {
  const a = qboAll_('Account', "Id = '" + String(accId).replace(/[^0-9]/g, '') + "'")[0];
  if (!a) throw new Error('حساب الصندوق رقم ' + accId + ' مش موجود في شركة QuickBooks المربوطة / Cash account not found');
  return payR2_(a.CurrentBalance || 0);
}

/* ---------- التحقق المشترك من حركات الواجهة ---------- */
function moveReq_(req) {
  req = String(req || '');
  if (!/^[0-9a-f]{16}$/.test(req)) throw new Error('رقم الطلب غير صحيح');
  return req;
}
function moveAmount_(v) {
  const n = payR2_(v);
  if (!(n > 0)) throw new Error('اكتب مبلغ أكبر من صفر / Enter an amount above zero');
  return n;
}
// التاريخ: من تاريخ البدء لحد النهارده، ومش أقدم من 60 يوم. dry: التجربة مسموحة قبل تاريخ البدء
function moveDay_(day, dry) {
  const today = todayCairo_();
  day = String(day || today);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isNaN(new Date(day + 'T00:00:00Z').getTime())) throw new Error('التاريخ غير صحيح / Invalid date');
  if (day > today) throw new Error('التاريخ لسه مجاش / The date is in the future');
  if (day < Utilities.formatDate(new Date(Date.now() - CASH.BACK_DAYS * 864e5), APP.TZ, 'yyyy-MM-dd')) throw new Error('التاريخ أقدم من ' + CASH.BACK_DAYS + ' يوم / The date is too old');
  if (!dry && beforeGoLive_(day)) throw new Error('التسجيل الفعلي بيبدأ من تاريخ البدء ' + goLive_() + ' / Before the go-live date');
  return day;
}
// سجل الشاشة. مبيرميش خطأ: القيد نفسه اتسجل خلاص في QBO
function moveLog_(key, e) {
  const list = jsonProp_(key, []);
  if (list.some(function (x) { return x.r === e.r; })) return;
  list.push(e);
  try { PropertiesService.getScriptProperties().setProperty(key, fitJson_(list.slice(-CASH.MAX))); }
  catch (err) { out_('WARN', 'WARN: الحركة اتسجلت في QuickBooks بس مش ظاهرة في سجل الشاشة: ' + err); }
}
function moveDone_(r, state) {
  return { recorded: !!(r.result && (r.result.qboId || r.result.dry)), status: r.status, error: r.error, summary: r.summary, log: r.log, secs: r.secs,
    qboId: (r.result && r.result.qboId) || '', state: state };
}
function moveFrom_(from) { return req_(from === 'bank' ? 'QBO_BANK_ACCOUNT_ID' : 'QBO_CASH_ACCOUNT_ID'); }

/* ---------- اللي بيتشغّل من الكارت (قراية بس) ---------- */
function cashCheck() {
  const s = cashSetup_(), bal = qboBalance_(req_('QBO_CASH_ACCOUNT_ID'));
  const noAcc = s.cats.concat(s.partners).filter(function (x) { return !x.acc; }).map(function (x) { return x.name; });
  out_('', 'رصيد الصندوق في QuickBooks: ' + bal);
  if (noAcc.length) out_('WARN', 'WARN: من غير حساب: ' + noAcc.join('، ') + '. اختار الحسابات من الخزنة ← الأنواع والشركاء.');
  if (!PropertiesService.getScriptProperties().getProperty('QBO_CASH_DIFF_ACCOUNT_ID')) out_('WARN', 'WARN: حساب فروق الخزنة ناقص، فمش هتقدر تسجّل فرق العدّ.');
  return { ok: true, balance: bal, noAccount: noAcc.length };
}
function cashPreview() { return cashCheck(); }

/* ---------- API لتاب الخزنة ---------- */
function api_cashBox(t) {
  auth_(t);
  const all = PropertiesService.getScriptProperties().getProperties();
  const out = { dry: dryRun_(CASH.DRY), goLive: all.GO_LIVE_DATE || '', today: todayCairo_(), backDays: CASH.BACK_DAYS, setup: cashSetup_(),
    log: jsonProp_(CASH.LOG, []).reverse(), counts: jsonProp_(CASH.COUNTS, []).reverse(), max: CASH.MAX,
    bank: !!all.QBO_BANK_ACCOUNT_ID, diffAcc: !!all.QBO_CASH_DIFF_ACCOUNT_ID, missing: all.QBO_CASH_ACCOUNT_ID ? [] : ['QBO_CASH_ACCOUNT_ID'] };
  if (!out.missing.length) try { out.balance = qboBalance_(all.QBO_CASH_ACCOUNT_ID); } catch (e) { out.balanceError = e.message; }
  return out;
}

function cashCleanList_(list, prefix) {
  const ids = {};
  return (Array.isArray(list) ? list : []).slice(0, 25).map(function (x) {
    let id = String(x.id || '').replace(/[^A-Za-z0-9]/g, '').substring(0, 10);
    while (!id || ids[id]) id = prefix + Utilities.getUuid().replace(/-/g, '').substring(0, 7);
    ids[id] = 1;
    return { id: id, name: String(x.name || '').trim().substring(0, 40), acc: String(x.acc || '').replace(/[^0-9]/g, '') };
  }).filter(function (x) { return x.name; });
}
function api_cashSetup(t, setup) {
  auth_(t);
  const s = { cats: cashCleanList_(setup && setup.cats, 'c'), partners: cashCleanList_(setup && setup.partners, 'p') };
  withLock_(function () { PropertiesService.getScriptProperties().setProperty(CASH.SETUP, JSON.stringify(s)); });
  return api_cashBox(t);
}

// m: { k: 'exp' مصروف | 'out' مسحوبات شريك | 'in' إيداع شريك, id, amount, from: 'cash'|'bank', day, note, req }
function api_cashMove(t, m) {
  auth_(t);
  m = m || {};
  const kind = m.k === 'in' || m.k === 'out' ? m.k : 'exp', dry = dryRun_(CASH.DRY), s = cashSetup_();
  const who = (kind === 'exp' ? s.cats : s.partners).filter(function (x) { return x.id === m.id; })[0];
  if (!who) throw new Error('النوع أو الشريك مش موجود / Not found');
  if (!who.acc) throw new Error('اختار حساب QuickBooks لـ "' + who.name + '" من الأنواع والشركاء / Pick its account first');
  const req = moveReq_(m.req), amount = moveAmount_(m.amount), day = moveDay_(m.day, dry), note = String(m.note || '').trim().substring(0, 80);
  const from = kind !== 'exp' && m.from === 'bank' ? 'bank' : 'cash', money = moveFrom_(from);
  if (String(money) === who.acc) throw new Error('حساب "' + who.name + '" هو نفسه حساب الصندوق أو البنك / Same account on both sides');

  const label = { exp: 'مصروف ', out: 'مسحوبات ', 'in': 'إيداع ' }[kind] + who.name + (note ? ' - ' + note : ''), tail = from === 'bank' ? ' (بنك)' : ' (صندوق)';
  const r = runLogged_('cash', 'manual', 'cashMove:' + who.name, function () {
    const prev = jsonProp_(CASH.LOG, []).filter(function (x) { return x.r === req; })[0];
    if (prev) return { qboId: prev.q, amount: prev.a, alreadyRecorded: true };
    const je = { DocNumber: { exp: 'EXP-', out: 'POU-', 'in': 'PIN-' }[kind] + req, TxnDate: day, PrivateNote: 'PetFriend cash | ' + label,
      Line: [payLine_('Debit', kind === 'in' ? money : who.acc, amount, label + (kind === 'in' ? tail : '')),
             payLine_('Credit', kind === 'in' ? who.acc : money, amount, label + (kind === 'in' ? '' : tail))] };
    if (dry) { out_('', 'DRY ' + JSON.stringify(je)); return { dry: true, amount: amount }; }
    const id = String(qboPost_('journalentry', je).JournalEntry.Id);
    moveLog_(CASH.LOG, { r: req, d: day, k: kind, n: who.name, a: amount, f: from, m: note, q: id });
    return { qboId: id, amount: amount };
  });
  return moveDone_(r, api_cashBox(t));
}

// عدّ الخزنة: بيتقارن برصيد QBO في نفس اللحظة. مفيش قيد هنا
function api_cashCount(t, counted, req) {
  auth_(t);
  req = moveReq_(req);
  const c = payR2_(counted);
  if (counted === '' || counted === null || counted === undefined || !(c >= 0)) throw new Error('اكتب المبلغ اللي عدّيته / Enter the counted amount');
  const book = qboBalance_(req_('QBO_CASH_ACCOUNT_ID'));
  withLock_(function () {
    const list = jsonProp_(CASH.COUNTS, []);
    if (list.some(function (x) { return x.id === req; })) return;
    list.push({ id: req, t: nowStr_(), c: c, b: book, x: payR2_(c - book), q: '' });
    PropertiesService.getScriptProperties().setProperty(CASH.COUNTS, fitJson_(list.slice(-CASH.MAX)));
  });
  return api_cashBox(t);
}

// تسجيل فرق آخر عدّ بس، ولو الرصيد متغيرش من ساعتها (عشان مصروف اتسجل بعد العدّ ميتحسبش مرتين)
function api_cashAdjust(t, id) {
  auth_(t);
  const list = jsonProp_(CASH.COUNTS, []), c = list[list.length - 1], dry = dryRun_(CASH.DRY);
  if (!c || c.id !== String(id)) throw new Error('الفرق بيتسجل لآخر عدّ بس / Only the latest count can be posted');
  if (c.q) throw new Error('الفرق ده اتسجل قبل كده (قيد ' + c.q + ')');
  if (!c.x) throw new Error('مفيش فرق / No difference');
  const day = moveDay_('', dry), cash = req_('QBO_CASH_ACCOUNT_ID'), acc = req_('QBO_CASH_DIFF_ACCOUNT_ID'), over = c.x > 0, amount = Math.abs(c.x), doc = 'CNT-' + c.id;
  const r = runLogged_('cash', 'manual', 'cashAdjust', function () {
    const label = (over ? 'زيادة' : 'عجز') + ' في عدّ الخزنة ' + c.t.slice(0, 16);
    const je = { DocNumber: doc, TxnDate: day, PrivateNote: 'PetFriend cash count | ' + label,
      Line: [payLine_('Debit', over ? cash : acc, amount, label), payLine_('Credit', over ? acc : cash, amount, label)] };
    if (dry) { out_('', 'DRY ' + JSON.stringify(je)); return { dry: true, amount: amount }; }
    if (!qboFindByDoc_('journalentry', doc).length && qboBalance_(cash) !== c.b) {
      throw new Error('رصيد الخزنة اتغير بعد العدّ. عدّها تاني وبعدين سجّل الفرق. / The balance changed after this count; count again.');
    }
    const qid = String(qboPost_('journalentry', je).JournalEntry.Id);
    withLock_(function () {
      const l = jsonProp_(CASH.COUNTS, []);
      l.forEach(function (x) { if (x.id === c.id) x.q = qid; });
      PropertiesService.getScriptProperties().setProperty(CASH.COUNTS, fitJson_(l));
    });
    return { qboId: qid, amount: amount };
  });
  return moveDone_(r, api_cashBox(t));
}
