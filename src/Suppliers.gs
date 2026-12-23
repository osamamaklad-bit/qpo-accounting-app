/*********************************************************
 * Suppliers.gs — الموردين: عليك كام لمين، وتسجيل السداد
 *
 * الأرصدة والفواتير المفتوحة بتتقري من QBO كل مرة، ومفيش نسخة منها متخزنة هنا.
 * السداد = Bill Payment في QBO من الصندوق أو البنك، وبيقفل أقدم الفواتير الأول.
 * التسجيل محاسبي بس: مفيش فلوس بتتحول من التطبيق.
 *
 * الأمان: SUPPLIERS_DRY_RUN (أي قيمة غير false = تجربة)، GO_LIVE_DATE، رقم طلب فريد لكل سداد،
 * ولو الفواتير اتغيرت من وقت ما الشاشة اتفتحت، السداد بيقف.
 *********************************************************/

const SUP = { LOG: 'SUPPLIERS_LOG', DRY: 'SUPPLIERS_DRY_RUN' };

function supBills_(vendorId) {
  return qboAll_('Bill', (vendorId ? "VendorRef = '" + vendorId + "' and " : '') + "Balance > '0'").map(function (b) {
    return { v: String((b.VendorRef || {}).value || ''), id: String(b.Id), no: b.DocNumber || '', d: b.TxnDate || '', total: payR2_(b.TotalAmt || 0), bal: payR2_(b.Balance || 0) };
  }).sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : Number(a.id) - Number(b.id); });
}
const supSum_ = function (list) { return payR2_(list.reduce(function (s, b) { return s + b.bal; }, 0)); };

// كل مورد عليه أو ليه رصيد. bal: رصيد QBO، open: مجموع الفواتير المفتوحة (الفرق = رصيد افتتاحي أو إشعار دائن أو دفعة مقدمة)
function supList_() {
  const by = {};
  supBills_().forEach(function (b) { (by[b.v] = by[b.v] || []).push(b); });
  return qboAll_('Vendor').map(function (v) {
    const bills = by[v.Id] || [];
    return { id: String(v.Id), name: v.DisplayName || '', bal: payR2_(v.Balance || 0), open: supSum_(bills), bills: bills };
  }).filter(function (v) { return v.bal || v.bills.length; }).sort(function (a, b) { return b.bal - a.bal; });
}

function suppliersCheck() {
  const list = supList_();
  list.forEach(function (v) { out_('', v.name + ' | ' + v.bal + ' | ' + v.bills.length + ' فاتورة'); });
  return { ok: true, suppliers: list.length, total: payR2_(list.reduce(function (s, v) { return s + Math.max(0, v.bal); }, 0)) };
}
function suppliersPreview() { return suppliersCheck(); }

function supState_() {
  const all = PropertiesService.getScriptProperties().getProperties();
  return { dry: dryRun_(SUP.DRY), goLive: all.GO_LIVE_DATE || '', today: todayCairo_(), backDays: CASH.BACK_DAYS,
    missing: ['QBO_CASH_ACCOUNT_ID', 'QBO_BANK_ACCOUNT_ID'].filter(function (k) { return !all[k]; }), log: jsonProp_(SUP.LOG, []).reverse() };
}
function api_suppliers(t) {
  auth_(t);
  const out = supState_();
  out.list = supList_();
  return out;
}

// أقدم فاتورة الأول
function supAllocate_(bills, amount) {
  let left = amount;
  const lines = [];
  bills.forEach(function (b) {
    const a = payR2_(Math.min(left, b.bal));
    if (a <= 0) return;
    lines.push({ Amount: a, LinkedTxn: [{ TxnId: b.id, TxnType: 'Bill' }] });
    left = payR2_(left - a);
  });
  return lines;
}

// p: { vendor, amount, from: 'cash'|'bank', day, open: مجموع الفواتير اللي الشاشة كانت عارضاه, req }
function api_supplierPay(t, p) {
  auth_(t);
  p = p || {};
  const vendor = String(p.vendor || ''), dry = dryRun_(SUP.DRY), req = moveReq_(p.req), amount = moveAmount_(p.amount), day = moveDay_(p.day, dry);
  if (!/^\d+$/.test(vendor)) throw new Error('المورد غير صحيح / Invalid supplier');
  const from = p.from === 'bank' ? 'bank' : 'cash', acc = moveFrom_(from), doc = 'PAY-' + req, name = String(p.name || '').trim().substring(0, 60);
  const r = runLogged_('suppliers', 'manual', 'supplierPay:' + name, function () {
    const prev = jsonProp_(SUP.LOG, []).filter(function (x) { return x.r === req; })[0];
    if (prev) return { qboId: prev.q, amount: prev.a, alreadyRecorded: true };
    const done = dry ? null : qboFindByDoc_('billpayment', doc)[0];   // اتسجل في محاولة قبل كده والرد ضاع
    let id = done ? String(done.Id) : '';
    if (!id) {
      const bills = supBills_(vendor), open = supSum_(bills);
      if (!(Math.abs(open - Number(p.open)) < 0.01)) throw new Error('فواتير المورد اتغيرت من وقت ما فتحت الشاشة. حدّث وجرّب تاني. / The bills changed; refresh and try again.');
      if (amount > open) throw new Error('المبلغ أكبر من الفواتير المفتوحة (' + open + ') / More than the open bills');
      const pay = { DocNumber: doc, TxnDate: day, VendorRef: { value: vendor }, PayType: 'Check', TotalAmt: amount,
        CheckPayment: { BankAccountRef: { value: acc }, PrintStatus: 'NotSet' },
        PrivateNote: 'PetFriend supplier payment | سداد ' + name + (from === 'bank' ? ' (بنك)' : ' (صندوق)'), Line: supAllocate_(bills, amount) };
      if (dry) { out_('', 'DRY ' + JSON.stringify(pay)); return { dry: true, amount: amount }; }
      id = String(qboPost_('billpayment', pay).BillPayment.Id);
    }
    moveLog_(SUP.LOG, { r: req, d: day, n: name, a: amount, f: from, q: id });
    return { qboId: id, amount: amount };
  });
  // لو القراية بعد السداد فشلت، النتيجة نفسها لازم توصل
  let state = null;
  try { state = api_suppliers(t); } catch (e) { out_('WARN', String(e)); }
  return moveDone_(r, state);
}
