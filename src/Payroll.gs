/*********************************************************
 * Payroll.gs — الإيجارات والرواتب ← قيود QBO
 *
 * البنود (الأسماء والمبالغ) متخزنة في Script Property اسمها PAYROLL_ITEMS، مش في الكود،
 * عشان الريبو عام. بتتعدل من تاب "الرواتب والإيجارات" في الواجهة.
 *
 * قيد الإيجار:  مدين مصروف الإيجار            / دائن الصندوق أو المستحق
 * قيد الراتب:   مدين مصروف الرواتب (الإجمالي) / دائن الصندوق أو المستحق (الصافي)
 *                                              / دائن الجزاءات أو سلف الموظفين (الخصم)
 * سلفة جديدة:   مدين سلف الموظفين             / دائن الصندوق أو المستحق  (ورصيد السلفة بيزيد)
 *
 * المدفوع من البنك لا يُرحَّل على حساب البنك أبدًا، لأن حوالات البنك تُسجَّل من كشف البنك فقط.
 * صافيه يذهب إلى الحساب الوسيط QBO_PAYROLL_PAYABLE_ACCOUNT_ID، وحوالة الكشف تُسجَّل عليه (مدين الوسيط / دائن البنك) فيعود إلى صفر.
 *
 * الأمان: وضع التجربة PAYROLL_DRY_RUN (أي قيمة غير false = تجربة)، GO_LIVE_DATE،
 * ونفس البند مينفعش يتدفع مرتين في نفس الشهر (PAYROLL_POSTED).
 *********************************************************/

const PAY = { ITEMS: 'PAYROLL_ITEMS', POSTED: 'PAYROLL_POSTED', DRY: 'PAYROLL_DRY_RUN' };

function payItems_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(PAY.ITEMS) || '[]'); }
  catch (e) { return []; }
}
// كل تغيير في البنود بيزوّد رقم النسخة، والواجهة لازم تحفظ على آخر نسخة (عشان الحفظ ما يرجّعش رصيد أو خصم قديم)
function payRev_() { return Number(PropertiesService.getScriptProperties().getProperty('PAYROLL_REV') || 0); }
function paySaveItems_(items) {
  const P = PropertiesService.getScriptProperties();
  P.setProperties({ PAYROLL_ITEMS: JSON.stringify(items), PAYROLL_REV: String(payRev_() + 1) }, false);
}
function payPosted_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(PAY.POSTED) || '{}'); }
  catch (e) { return {}; }
}
function payDry_() { return dryRun_(PAY.DRY); }
// تعديل بند واحد تحت قفل (عشان ما يتعارضش مع حفظ من الواجهة في نفس اللحظة)
/* ---------- كشف حساب السلف: كل سلفة وكل خصم وكل تعديل يدوي للرصيد ----------
 * متخزن في PAYROLL_ADV_HIST = { id: [ {d, k:'adv'|'ded'|'edit', a: +زيادة/-نقص, b: الرصيد بعدها, q: رقم قيد QBO, n: ملاحظة} ] }
 * بيتكتب جوه نفس القفل اللي بيغيّر الرصيد، وبيحتفظ بآخر 60 حركة لكل موظف. */
const PAY_HIST = 'PAYROLL_ADV_HIST', PAY_HIST_MAX = 60;
function payHist_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(PAY_HIST) || '{}'); } catch (e) { return {}; }
}
// مبيرميش خطأ أبدًا: الكشف للمتابعة بس، ومينفعش يوقف تحديث الرصيد
function payHistAdd_(id, e) {
  try {
    const h = payHist_(), list = h[id] || [];
    e.d = e.d || Utilities.formatDate(new Date(), APP.TZ, 'yyyy-MM-dd');
    list.push(e);
    h[id] = list.slice(-PAY_HIST_MAX);
    // لو الحجم زاد عن حد الخاصية: نشيل أقدم حركة من أطول كشف
    let s = JSON.stringify(h);
    while (propBytes_(s) > PROP_MAX_BYTES) {
      const longest = Object.keys(h).sort(function (a, b) { return h[b].length - h[a].length; })[0];
      if (!longest || h[longest].length <= 1) break;
      h[longest].shift(); s = JSON.stringify(h);
    }
    PropertiesService.getScriptProperties().setProperty(PAY_HIST, s);
  } catch (err) { out_('WARN', 'WARN: لم يُحفظ كشف السلف: ' + err); }
}

function payUpdateItem_(id, fn) {
  const lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    const items = payItems_(), cur = items.filter(function (x) { return x.id === id; })[0];
    if (cur) { fn(cur); paySaveItems_(items); }
  } finally { lock.releaseLock(); }
}
function payPeriod_(d) { return Utilities.formatDate(d || new Date(), APP.TZ, 'yyyy-MM'); }
// الشهر اللي قبل 'yyyy-MM'
function payPrevPeriod_(p) {
  const y = Number(p.slice(0, 4)), m = Number(p.slice(5, 7));
  return m === 1 ? (y - 1) + '-12' : y + '-' + ('0' + (m - 1)).slice(-2);
}
const payR2_ = x => Math.round(Number(x) * 100) / 100;

// بيتأكد من شكل البند قبل الحفظ
function payClean_(it) {
  const type = it.type === 'rent' ? 'rent' : 'salary';
  const ded = it.deduction || {};
  const kind = type === 'salary' && (ded.kind === 'penalty' || ded.kind === 'advance') ? ded.kind : 'none';
  return {
    id: String(it.id || Utilities.getUuid().substring(0, 8)).replace(/[^A-Za-z0-9]/g, '').substring(0, 10),
    type: type,
    name: String(it.name || '').trim().substring(0, 60),
    amount: Math.max(0, payR2_(it.amount || 0)),
    payFrom: it.payFrom === 'bank' ? 'bank' : 'cash',
    recurrence: it.recurrence === 'manual' ? 'manual' : 'monthly',
    day: Math.min(28, Math.max(1, Math.round(Number(it.day) || 1))),
    deduction: { kind: kind, amount: kind === 'none' ? 0 : Math.max(0, payR2_(ded.amount || 0)), note: String(ded.note || '').substring(0, 80) },
    advanceBalance: type === 'salary' ? Math.max(0, payR2_(it.advanceBalance || 0)) : 0
  };
}

function payAccounts_() {
  return {
    rent: req_('QBO_RENT_EXPENSE_ACCOUNT_ID'),
    salary: req_('QBO_SALARY_EXPENSE_ACCOUNT_ID')
  };
}
// الطرف الدائن: الصندوق، أو الحساب الوسيط للمدفوع من البنك (وليس البنك نفسه، حتى لا يتكرر مع كشف البنك)
function payFromAcct_(it) {
  if (it.payFrom !== 'bank') return req_('QBO_CASH_ACCOUNT_ID');
  const P = PropertiesService.getScriptProperties(), id = req_(PAY_PAYABLE);
  if (id === P.getProperty('QBO_BANK_ACCOUNT_ID') || id === P.getProperty('QBO_CASH_ACCOUNT_ID')) {
    throw new Error('حساب الرواتب والإيجارات المستحقة هو نفسه حساب البنك أو الصندوق. اختر حسابًا وسيطًا من إعدادات الرواتب. / The payroll payable account must not be the bank or cash account (' + PAY_PAYABLE + ')');
  }
  return id;
}
const payFromText_ = function (it) { return it.payFrom === 'bank' ? ' (مستحق، يُسدَّد من البنك)' : ' (صندوق)'; };

function payLine_(type, acct, amount, desc) {
  return { DetailType: 'JournalEntryLineDetail', Amount: payR2_(amount), Description: String(desc).substring(0, 400),
    JournalEntryLineDetail: { PostingType: type, AccountRef: { value: String(acct) } } };
}

// الخصم والصافي (من غير حسابات، عشان التجربة تشتغل حتى لو الحسابات لسه ناقصة)
function payCalc_(it) {
  if (it.type !== 'salary') return { ded: 0, kind: 'none', net: payR2_(it.amount) };
  const kind = (it.deduction && it.deduction.kind) || 'none';
  let ded = kind === 'none' ? 0 : Math.min(it.deduction.amount || 0, it.amount);
  if (kind === 'advance') ded = Math.min(ded, it.advanceBalance || 0);
  ded = payR2_(ded);
  return { ded: ded, kind: ded > 0 ? kind : 'none', net: payR2_(it.amount - ded) };
}
const PAY_PAYABLE = 'QBO_PAYROLL_PAYABLE_ACCOUNT_ID';
const PAY_ACCOUNT_KEYS = ['QBO_RENT_EXPENSE_ACCOUNT_ID', 'QBO_SALARY_EXPENSE_ACCOUNT_ID', 'QBO_CASH_ACCOUNT_ID', PAY_PAYABLE,
  'QBO_PENALTIES_ACCOUNT_ID', 'QBO_ADVANCES_ACCOUNT_ID'];
// الحسابات الناقصة. الحساب الوسيط لا يلزم إلا إذا كان هناك بند يُدفع من البنك
function payMissing_(all, items) {
  const bank = items.some(function (x) { return x.payFrom === 'bank'; });
  return PAY_ACCOUNT_KEYS.filter(function (k) { return !all[k] && (k !== PAY_PAYABLE || bank); });
}

// قيد بند واحد عن شهر معيّن
function payBuildJournal_(it, period) {
  const A = payAccounts_(), from = payFromAcct_(it);
  const label = (it.type === 'rent' ? 'إيجار ' : 'راتب ') + it.name + ' ' + period;
  const lines = [];
  const c = payCalc_(it), ded = c.ded, kind = c.kind;

  if (it.type === 'rent') {
    lines.push(payLine_('Debit', A.rent, it.amount, label));
    lines.push(payLine_('Credit', from, it.amount, label + payFromText_(it)));
  } else {
    const net = c.net;
    lines.push(payLine_('Debit', A.salary, it.amount, label));
    if (net > 0) lines.push(payLine_('Credit', from, net, 'صافي ' + label + payFromText_(it)));
    if (ded > 0) {
      const acct = kind === 'penalty' ? req_('QBO_PENALTIES_ACCOUNT_ID') : req_('QBO_ADVANCES_ACCOUNT_ID');
      lines.push(payLine_('Credit', acct, ded, (kind === 'penalty' ? 'جزاء ' : 'خصم سلفة ') + it.name +
        (it.deduction.note ? ' - ' + it.deduction.note : '')));
    }
  }
  return {
    je: { DocNumber: ('PR' + period.replace('-', '') + '-' + it.id).substring(0, 21), TxnDate: Utilities.formatDate(new Date(), APP.TZ, 'yyyy-MM-dd'),
      PrivateNote: 'PetFriend payroll ' + period + ' ' + it.id + ' | ' + label, Line: lines },
    ded: ded, kind: kind
  };
}

// بيرحّل بند واحد (أو بيطبع القيد لو تجربة). بيرجع ملخص.
function payPostOne_(it, period, posted) {
  const key = period + ':' + it.id;
  if (posted[key]) return { id: it.id, name: it.name, skipped: 'already paid ' + period + ' (QBO ' + posted[key] + ')' };
  if (!(it.amount > 0)) return { id: it.id, name: it.name, skipped: 'amount is 0' };
  const b = payBuildJournal_(it, period);
  if (payDry_()) {
    out_('', 'DRY ' + key + ' ' + JSON.stringify(b.je));
    return { id: it.id, name: it.name, dry: true, net: payR2_(it.amount - b.ded), deduction: b.ded, bank: it.payFrom === 'bank' };
  }
  needGoLive_(false);
  if (beforeGoLive_(todayCairo_())) return { id: it.id, name: it.name, skipped: 'before GO_LIVE_DATE ' + goLive_() };
  const res = qboPost_('journalentry', b.je);
  posted[key] = String(res.JournalEntry.Id);
  PropertiesService.getScriptProperties().setProperty(PAY.POSTED, fitJson_(posted));
  // الخصم اتطبق مرة واحدة: بيتمسح، ورصيد السلفة بيقل
  if (b.kind !== 'none') payUpdateItem_(it.id, function (cur) {
    if (b.kind === 'advance') {
      cur.advanceBalance = payR2_(Math.max(0, cur.advanceBalance - b.ded));
      payHistAdd_(it.id, { k: 'ded', a: -b.ded, b: cur.advanceBalance, q: posted[key], n: period + (it.deduction.note ? ' - ' + it.deduction.note : '') });
    }
    cur.deduction = { kind: 'none', amount: 0, note: '' };
  });
  return { id: it.id, name: it.name, qboId: posted[key], net: payR2_(it.amount - b.ded), deduction: b.ded, bank: it.payFrom === 'bank' };
}

/* ---------- اللي بيتشغّل من الكارت والموعد ---------- */

// البنود الشهرية اللي ميعادها جه الشهر ده ولسه متدفعتش
function payrollRunDue() {
  const period = payPeriod_(), day = Number(Utilities.formatDate(new Date(), APP.TZ, 'd'));
  const posted = payPosted_(), results = [];
  needGoLive_(payDry_());
  payItems_().forEach(function (it) {
    if (it.recurrence !== 'monthly' || it.day > day) return;
    try { results.push(payPostOne_(it, period, posted)); }
    catch (err) { out_('ERROR', it.name + ': ' + err); results.push({ id: it.id, name: it.name, error: String(err) }); }
  });
  return { ok: true, period: period, dryRun: payDry_(), results: results };
}

// ما يشغّله الموعد اليومي: تذكير فقط، ولا يرحّل شيئًا. الدفع بزر من المستخدم.
function payrollRemind() {
  const today = todayCairo_(), due = payMonthly_().filter(function (x) { return x.date <= today; });
  due.forEach(function (x) { out_('', x.name + ' | ' + x.net + ' | ' + x.date); });
  if (due.length) out_('WARN', 'WARN: بنود مستحقة لم تُدفع: ' + due.length + '. لم يُرحَّل شيء. ادفعها من صفحة الرواتب.');
  return { payDue: due.length, total: payR2_(due.reduce(function (s, x) { return s + x.net; }, 0)) };
}

// تجربة لكل البنود (الشهري واليدوي) من غير ترحيل: المبالغ بتظهر حتى لو الحسابات ناقصة
function payrollPreview() {
  const period = payPeriod_(), posted = payPosted_(), all = PropertiesService.getScriptProperties().getProperties();
  const tot = { rent: 0, salaries: 0, deductions: 0, net: 0, cash: 0, bank: 0 };
  const items = payItems_(), missing = payMissing_(all, items);
  items.forEach(function (it) {
    const c = payCalc_(it), paid = posted[period + ':' + it.id];
    tot[it.type === 'rent' ? 'rent' : 'salaries'] += it.amount; tot.deductions += c.ded; tot.net += c.net; tot[it.payFrom === 'bank' ? 'bank' : 'cash'] += c.net;
    out_('', (paid ? '[PAID QBO ' + paid + '] ' : '') + (it.type === 'rent' ? 'إيجار ' : 'راتب ') + it.name + ' | ' + it.amount +
      (c.ded ? ' - ' + (c.kind === 'penalty' ? 'جزاء ' : 'سلفة ') + c.ded : '') + ' = ' + c.net + ' | ' + (it.payFrom === 'bank' ? 'مستحق من البنك' : 'صندوق') +
      ' | ' + (it.recurrence === 'monthly' ? 'شهري يوم ' + it.day : 'يدوي'));
  });
  if (missing.length) out_('WARN', 'حسابات ناقصة في الإعدادات (التجربة تعمل، لكن الترحيل يحتاجها): ' + missing.join(', '));
  Object.keys(tot).forEach(function (k) { tot[k] = payR2_(tot[k]); });
  return { ok: true, period: period, lines: items.length, totals: tot };
}

/* ---------- API للتاب ---------- */

// كشف حساب سلف موظف
function api_payrollStatement(t, id) {
  auth_(t);
  const it = payItems_().filter(function (x) { return x.id === id; })[0];
  if (!it) throw new Error('الموظف غير موجود / Employee not found');
  const list = payHist_()[id] || [];
  const moved = list.reduce(function (s, e) { return s + (Number(e.a) || 0); }, 0);
  return { name: it.name, balance: it.advanceBalance || 0, opening: payR2_((it.advanceBalance || 0) - moved), entries: list, max: PAY_HIST_MAX };
}

// أول شهر غير مدفوع لكل بند شهري: {name, date, net}. ما قبل تاريخ البدء لا يُحسب
function payMonthly_() {
  const today = todayCairo_(), go = goLive_(), posted = payPosted_(), P0 = today.slice(0, 7), list = [];
  payItems_().forEach(function (it) {
    if (it.recurrence !== 'monthly' || !(it.amount > 0)) return;
    let p = P0;
    const date = function () { return p + '-' + ('0' + it.day).slice(-2); };
    for (let i = 0; i < 36 && (posted[p + ':' + it.id] || p < go.slice(0, 7)); i++) {
      const y = Number(p.slice(0, 4)), m = Number(p.slice(5, 7));
      p = m === 12 ? (y + 1) + '-01' : y + '-' + ('0' + (m + 1)).slice(-2);
    }
    list.push({ name: it.name, date: laterDate_(date(), go), net: payCalc_(it).net });
  });
  return list;
}
// أقرب دفعة شهرية للرئيسية: {date, count, total الصافي, due: ميعادها جه}
function payNext_() {
  const today = todayCairo_(), list = payMonthly_();
  if (!list.length) return null;
  const first = list.map(function (x) { return x.date; }).sort()[0], due = first <= today;
  const now = list.filter(function (x) { return due ? x.date <= today : x.date === first; });
  return { date: first, count: now.length, total: payR2_(now.reduce(function (s, x) { return s + x.net; }, 0)), due: due };
}

function api_payroll(t) {
  auth_(t);
  const all = PropertiesService.getScriptProperties().getProperties();
  const period = payPeriod_(), prev = payPrevPeriod_(period), posted = payPosted_();
  const need = PAY_ACCOUNT_KEYS;
  const paidIn = function (p) {
    return Object.keys(posted).filter(function (k) { return k.indexOf(p + ':') === 0; })
      .reduce(function (m, k) { m[k.split(':')[1]] = posted[k]; return m; }, {});
  };
  const items = payItems_();
  return {
    items: items,
    rev: payRev_(),
    period: period,
    today: todayCairo_(),
    paid: paidIn(period),
    prevPeriod: prev,
    prevPaid: paidIn(prev),
    dry: payDry_(),
    goLive: all.GO_LIVE_DATE || '',
    missing: payMissing_(all, items),
    accounts: need.reduce(function (m, k) { m[k] = all[k] || ''; return m; }, {})
  };
}

function api_payrollSave(t, items, rev) {
  auth_(t);
  if (!Array.isArray(items) || items.length > 60) throw new Error('قائمة غير صحيحة');
  const lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
  if (rev !== undefined && rev !== null && Number(rev) !== payRev_()) {
    throw new Error('تغيّرت البنود منذ أن فتحت الصفحة (سُجّلت دفعة أو سلفة). حدّث الصفحة، وأعد التعديل، ثم احفظ. / The lines changed since you opened this tab. Reload, re-apply your edits and save.');
  }
  const clean = items.map(payClean_).filter(function (x) { return x.name; });
  const ids = {};
  clean.forEach(function (x) { while (ids[x.id]) x.id = Utilities.getUuid().substring(0, 8); ids[x.id] = 1; });
  // أي تغيير يدوي في رصيد السلفة يتسجل في الكشف (من غير قيد QBO)
  const old = payItems_().reduce(function (m, x) { m[x.id] = x.advanceBalance || 0; return m; }, {});
  clean.forEach(function (x) {
    if (x.type !== 'salary') return;
    const before = old[x.id] || 0, diff = payR2_((x.advanceBalance || 0) - before);
    if (diff) payHistAdd_(x.id, { k: 'edit', a: diff, b: x.advanceBalance || 0 });
  });
  paySaveItems_(clean);
  } finally { lock.releaseLock(); }
  return api_payroll(t);
}

// period: الشهر الحالي (الافتراضي) أو اللي قبله. تاريخ القيد نفسه هو يوم الدفع.
function api_payrollPay(t, id, period) {
  auth_(t);
  const now = payPeriod_();
  period = period || now;
  if (period !== now && period !== payPrevPeriod_(now)) throw new Error('الدفع متاح للشهر الحالي أو السابق فقط / Only this month or last month');
  const it = payItems_().filter(function (x) { return x.id === id; })[0];
  if (!it) throw new Error('البند غير موجود');
  const r = runLogged_('payroll', 'manual', 'payrollPay:' + it.name + ' ' + period, function () {
    const res = payPostOne_(it, period, payPosted_());
    if (res.skipped) throw new Error(res.skipped);
    return res;
  });
  return { status: r.status, error: r.error, summary: r.summary, log: r.log, secs: r.secs, state: api_payroll(t) };
}

// سلفة جديدة لموظف: قيد + زيادة الرصيد
// req: رقم فريد من الواجهة لكل سلفة. إعادة نفس الطلب (الرد ضاع مثلاً) بترجع لنفس القيد، والرصيد بيزيد مرة واحدة.
function api_payrollAdvance(t, id, amount, req) {
  auth_(t);
  amount = payR2_(amount);
  if (!(amount > 0)) throw new Error('اكتب مبلغ السلفة');
  const it = payItems_().filter(function (x) { return x.id === id && x.type === 'salary'; })[0];
  if (!it) throw new Error('الموظف غير موجود');
  req = String(req || Utilities.getUuid()).toLowerCase().replace(/[^0-9a-f]/g, '').substring(0, 16);
  if (req.length < 16) throw new Error('رقم الطلب غير صحيح');
  const r = runLogged_('payroll', 'manual', 'payrollAdvance:' + it.name, function () {
    const from = payFromAcct_(it);
    const day = Utilities.formatDate(new Date(), APP.TZ, 'yyyy-MM-dd');
    const je = { DocNumber: 'ADV-' + req, TxnDate: day,
      PrivateNote: 'PetFriend advance ' + it.id + ' | سلفة ' + it.name,
      Line: [payLine_('Debit', req_('QBO_ADVANCES_ACCOUNT_ID'), amount, 'سلفة ' + it.name),
             payLine_('Credit', from, amount, 'سلفة ' + it.name + payFromText_(it))] };
    if (payDry_()) { out_('', 'DRY advance ' + JSON.stringify(je)); return { dry: true, amount: amount }; }
    needGoLive_(false);
    if (beforeGoLive_(day)) throw new Error('before GO_LIVE_DATE ' + goLive_());
    const res = qboPost_('journalentry', je);
    const qid = String(res.JournalEntry.Id);
    if (res.duplicate && (payHist_()[id] || []).some(function (e) { return e.k === 'adv' && e.q === qid; })) {
      return { qboId: qid, amount: amount, alreadyRecorded: true };   // القيد والرصيد اتسجلوا في محاولة قبل كده
    }
    payUpdateItem_(id, function (cur) {
      cur.advanceBalance = payR2_((cur.advanceBalance || 0) + amount);
      payHistAdd_(id, { d: day, k: 'adv', a: amount, b: cur.advanceBalance, q: qid });
    });
    return { qboId: res.JournalEntry.Id, amount: amount };
  });
  // recorded: السلفة اتسجلت فعلًا (أو تجربة)، فالواجهة تقدر تبدأ رقم طلب جديد
  return { recorded: !!(r.result && (r.result.qboId || r.result.dry)), status: r.status, error: r.error, summary: r.summary, log: r.log, secs: r.secs, state: api_payroll(t) };
}
