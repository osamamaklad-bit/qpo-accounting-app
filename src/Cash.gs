/*********************************************************
 * Cash.gs — عدّ الخزنة اليومي وتسجيل فرقه ← قيد QBO
 *
 * العجز: مدين حساب فروق الخزنة / دائن الصندوق، والزيادة بالعكس.
 * العدّ وحده لا يكتب شيئًا في QBO، والفرق يُسجَّل بزر منفصل.
 *
 * الأمان: CASH_DRY_RUN (أي قيمة غير false = تجربة)، وGO_LIVE_DATE، ورقم طلب فريد لكل عدّ:
 * إعادة الطلب نفسه (إذا ضاع الرد مثلًا) تعود إلى القيد نفسه.
 *********************************************************/

const CASH = { COUNTS: 'CASH_COUNTS', DRY: 'CASH_DRY_RUN', MAX: 60 };

function jsonProp_(key, def) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || '') || def; } catch (e) { return def; }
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
  if (!a) throw new Error('حساب الصندوق رقم ' + accId + ' غير موجود في شركة QuickBooks المرتبطة / Cash account not found');
  return payR2_(a.CurrentBalance || 0);
}

/* ---------- التحقق من طلبات الواجهة ---------- */
function moveReq_(req) {
  req = String(req || '');
  if (!/^[0-9a-f]{16}$/.test(req)) throw new Error('رقم الطلب غير صحيح');
  return req;
}
function moveDone_(r, state) {
  return { recorded: !!(r.result && (r.result.qboId || r.result.dry)), status: r.status, error: r.error, summary: r.summary, log: r.log, secs: r.secs,
    qboId: (r.result && r.result.qboId) || '', state: state };
}
/* ---------- اللي بيتشغّل من الكارت (قراية بس) ---------- */
function cashCheck() {
  const bal = qboBalance_(req_('QBO_CASH_ACCOUNT_ID'));
  out_('', 'رصيد الصندوق في QuickBooks: ' + bal);
  if (!PropertiesService.getScriptProperties().getProperty('QBO_CASH_DIFF_ACCOUNT_ID')) out_('WARN', 'WARN: حساب فروق الخزنة غير محدد، لذلك لا يمكن تسجيل فرق العدّ.');
  return { ok: true, balance: bal };
}
function cashPreview() { return cashCheck(); }

/* ---------- API لتاب الخزنة ---------- */
function api_cashBox(t) {
  auth_(t);
  const all = PropertiesService.getScriptProperties().getProperties();
  const out = { dry: dryRun_(CASH.DRY), goLive: all.GO_LIVE_DATE || '', today: todayCairo_(),
    counts: jsonProp_(CASH.COUNTS, []).reverse(), max: CASH.MAX,
    diffAcc: !!all.QBO_CASH_DIFF_ACCOUNT_ID, missing: all.QBO_CASH_ACCOUNT_ID ? [] : ['QBO_CASH_ACCOUNT_ID'] };
  if (!out.missing.length) try { out.balance = qboBalance_(all.QBO_CASH_ACCOUNT_ID); } catch (e) { out.balanceError = e.message; }
  return out;
}

// عدّ الخزنة: بيتقارن برصيد QBO في نفس اللحظة. مفيش قيد هنا
function api_cashCount(t, counted, req) {
  auth_(t);
  req = moveReq_(req);
  const c = payR2_(counted);
  if (counted === '' || counted === null || counted === undefined || !(c >= 0)) throw new Error('اكتب المبلغ الذي عددته / Enter the counted amount');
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
  if (!c || c.id !== String(id)) throw new Error('يمكن تسجيل فرق آخر عدّ فقط / Only the latest count can be posted');
  if (c.q) throw new Error('سُجّل هذا الفرق من قبل (قيد ' + c.q + ')');
  if (!c.x) throw new Error('لا يوجد فرق / No difference');
  // رصيد الدفاتر صفر أو أقل = لم يُدخل الرصيد الافتتاحي بعد، فالفرق هنا هو نقدية الخزنة كلها وليس زيادة
  if (!(c.b > 0)) throw new Error('رصيد الصندوق في QuickBooks عند العدّ كان ' + c.b + '، فالغالب أن الرصيد الافتتاحي لم يُدخل بعد. أدخله في QuickBooks، ثم أعد العدّ. / The cash account had no balance in QuickBooks: enter the opening balance first, then count again.');
  const day = todayCairo_();
  needGoLive_(dry);
  if (!dry && beforeGoLive_(day)) throw new Error('يبدأ التسجيل الفعلي من تاريخ البدء ' + goLive_() + ' / Before the go-live date');
  const cash = req_('QBO_CASH_ACCOUNT_ID'), acc = req_('QBO_CASH_DIFF_ACCOUNT_ID'), over = c.x > 0, amount = Math.abs(c.x), doc = 'CNT-' + c.id;
  const r = runLogged_('cash', 'manual', 'cashAdjust', function () {
    const label = (over ? 'زيادة' : 'عجز') + ' في عدّ الخزنة ' + c.t.slice(0, 16);
    const je = { DocNumber: doc, TxnDate: day, PrivateNote: 'PetFriend cash count | ' + label,
      Line: [payLine_('Debit', over ? cash : acc, amount, label), payLine_('Credit', over ? acc : cash, amount, label)] };
    if (dry) { out_('', 'DRY ' + JSON.stringify(je)); return { dry: true, amount: amount }; }
    if (!qboFindByDoc_('journalentry', doc).length && qboBalance_(cash) !== c.b) {
      throw new Error('تغيّر رصيد الخزنة بعد العدّ. أعد العدّ ثم سجّل الفرق. / The balance changed after this count; count again.');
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
