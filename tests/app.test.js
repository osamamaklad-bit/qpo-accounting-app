// بيشغّل ملفات src/ في Node بخدمات Apps Script وهمية. مفيش أي اتصال حقيقي.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const SRC = path.join(__dirname, '..', 'src');

function app(opts) {
  opts = opts || {};
  const w = { now: new Date(opts.now || '2027-01-10T10:00:00Z'), props: Object.assign({
    QBO_REALM_ID: '1', SHOP: 's.myshopify.com', PAYROLL_DRY_RUN: 'false', GO_LIVE_DATE: '2026-01-01', APP_PASSWORD: 'correct horse battery',
    QBO_RENT_EXPENSE_ACCOUNT_ID: '1', QBO_SALARY_EXPENSE_ACCOUNT_ID: '2', QBO_CASH_ACCOUNT_ID: '3', QBO_BANK_ACCOUNT_ID: '4', QBO_ADVANCES_ACCOUNT_ID: '5',
    PAYROLL_ITEMS: JSON.stringify([{ id: 'e1', type: 'salary', name: 'X', amount: 5000, payFrom: 'cash', recurrence: 'monthly', day: 1, advanceBalance: 0, deduction: { kind: 'none' } }])
  }, opts.props), cache: { QBO_ACCESS_TOKEN: 'q', APP_S_tok: '1' }, journals: [], qbo: {}, urls: [], shopify: opts.shopify };
  let log = [];
  const res = o => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(o) });
  const p2 = n => String(n).padStart(2, '0');
  const g = {
    console, crypto: undefined,
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => k in w.props ? w.props[k] : null, setProperty: (k, v) => { w.props[k] = String(v); },
      setProperties: o => Object.assign(w.props, o), getProperties: () => Object.assign({}, w.props), deleteProperty: k => { delete w.props[k]; } }) },
    CacheService: { getScriptCache: () => ({ get: k => w.cache[k] || null, put: (k, v) => { w.cache[k] = v; }, remove: k => { delete w.cache[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
    Logger: { log: m => log.push(m), clear() { log = []; }, getLog: () => log.join('\n') },
    Utilities: { getUuid: () => crypto.randomUUID(), sleep() {}, DigestAlgorithm: { SHA_256: 'sha256' }, Charset: {},
      computeDigest: (a, s) => crypto.createHash('sha256').update(s).digest(), base64Encode: b => Buffer.from(b).toString('base64'),
      formatDate: (d, tz, f) => { d = new Date(d.getTime() === undefined ? d : d); return f.replace('yyyy', d.getUTCFullYear()).replace('MM', p2(d.getUTCMonth() + 1)).replace('dd', p2(d.getUTCDate()))
        .replace('HH', p2(d.getUTCHours())).replace('mm', p2(d.getUTCMinutes())).replace('ss', '00').replace(/^d$/, d.getUTCDate()); } },
    UrlFetchApp: { fetch: (u, o) => {
      w.urls.push(u);
      if (/graphql\.json/.test(u)) { const b = JSON.parse(o.payload); return res({ data: w.shopify(b.query, b.variables) }); }
      if (/query\?/.test(u) && !/DocNumber/.test(u)) { const q = decodeURIComponent(u), e = q.match(/from (\w+)/i)[1], id = q.match(/ Id = '(\w+)'/);
        return res({ QueryResponse: { [e]: (w.qbo[e] || []).filter(x => (!id || x.Id === id[1])) } }); }
      if (/query\?/.test(u)) { const m = decodeURIComponent(u).match(/DocNumber = '([^']*)'/); const f = w.journals.filter(j => m && j.DocNumber === m[1]);
        return res({ QueryResponse: f.length ? { JournalEntry: f } : {} }); }
      const j = Object.assign(JSON.parse(o.payload), { Id: String(100 + w.journals.length) }); w.journals.push(j); return res({ JournalEntry: j });   // من غير TotalAmt عن قصد
    } }
  };
  const RealDate = Date;
  g.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(w.now); } static now() { return w.now.getTime(); } };
  vm.createContext(g);
  ['Alex', 'Backup', 'Bosta', 'Cash', 'Core', 'GoogleAds', 'Kashier', 'MetaAds', 'Noon', 'PO', 'Payroll', 'Products', 'Stock', 'Suppliers'].forEach(f => vm.runInContext(fs.readFileSync(path.join(SRC, f + '.gs'), 'utf8'), g, { filename: f + '.gs' }));
  vm.runInContext('writeLog_ = finishLog_ = function () {};', g);
  w.g = g; w.run = c => vm.runInContext(c, g);
  w.item = () => JSON.parse(w.props.PAYROLL_ITEMS)[0];
  return w;
}
const REQ = 'aaaaaaaaaaaaaaaa', REQ2 = 'bbbbbbbbbbbbbbbb';

/* ---------- السلف ---------- */
test('repeating one advance request posts one journal and raises the balance once', () => {
  const a = app();
  assert.equal(a.g.api_payrollAdvance('tok', 'e1', 1000, REQ).recorded, true);
  a.now = new Date('2027-01-11T10:05:00Z');
  assert.equal(a.g.api_payrollAdvance('tok', 'e1', 1000, REQ).recorded, true);
  assert.equal(a.journals.length, 1); assert.equal(a.item().advanceBalance, 1000);
});
test('two separate equal advances in one minute post two journals', () => {
  const a = app();
  a.g.api_payrollAdvance('tok', 'e1', 1000, REQ); a.g.api_payrollAdvance('tok', 'e1', 1000, REQ2);
  assert.equal(a.journals.length, 2); assert.equal(a.item().advanceBalance, 2000);
});
test('if the journal posted but the balance was not saved, the retry fixes the balance', () => {
  const a = app();
  a.g.api_payrollAdvance('tok', 'e1', 1000, REQ);
  const it = a.item(); it.advanceBalance = 0; a.props.PAYROLL_ITEMS = JSON.stringify([it]); delete a.props.PAYROLL_ADV_HIST;
  a.g.api_payrollAdvance('tok', 'e1', 1000, REQ);
  assert.equal(a.journals.length, 1); assert.equal(a.item().advanceBalance, 1000);
});
test('a skipped advance (another run in progress) is not reported as recorded', () => {
  const a = app(); a.cache.APP_RUN_payroll = '1';
  assert.equal(a.g.api_payrollAdvance('tok', 'e1', 1000, REQ).recorded, false);
  assert.equal(a.journals.length, 0);
});

/* ---------- الرواتب ---------- */
test('last month can be paid in January without skipping January', () => {
  const a = app({ now: '2027-01-02T10:00:00Z' });
  const r = a.g.api_payrollPay('tok', 'e1', '2026-12');
  assert.equal(r.status, 'ok'); assert.equal(r.state.prevPaid.e1, '100'); assert.equal(r.state.paid.e1, undefined);
  a.run('payrollRunDue()');
  assert.deepEqual(a.journals.map(j => j.DocNumber), ['PR202612-e1', 'PR202701-e1']);
  assert.equal(a.journals[0].TxnDate, '2027-01-02');
});
test('payroll defaults to this month and refuses other months', () => {
  const a = app();
  a.g.api_payrollPay('tok', 'e1'); assert.equal(a.journals[0].DocNumber, 'PR202701-e1');
  assert.throws(() => a.g.api_payrollPay('tok', 'e1', '2026-11')); assert.throws(() => a.g.api_payrollPay('tok', 'e1', '2027-02'));
});

/* المدفوع من البنك: لا يُرحَّل على حساب البنك (4) أبدًا، بل على الحساب الوسيط (6) */
const bankApp = (props, item) => app({ props: Object.assign({ QBO_PAYROLL_PAYABLE_ACCOUNT_ID: '6', QBO_PENALTIES_ACCOUNT_ID: '7',
  PAYROLL_ITEMS: JSON.stringify([Object.assign({ id: 'e1', type: 'salary', name: 'X', amount: 5000, payFrom: 'bank', recurrence: 'monthly', day: 1, advanceBalance: 800, deduction: { kind: 'none' } }, item)]) }, props) });
const sidesOf = j => j.Line.map(l => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount]);
test('a bank-paid salary, rent or advance is credited to the payable account, never to the bank', () => {
  const pay = item => { const a = bankApp({}, item), r = a.g.api_payrollPay('tok', 'e1'); assert.equal(r.status, 'ok'); assert.equal(JSON.parse(r.summary).bank, true); return [sidesOf(a.journals[0]), a.item()]; };
  const [adv, left] = pay({ deduction: { kind: 'advance', amount: 300 } });
  assert.deepEqual(adv, [['Debit', '2', 5000], ['Credit', '6', 4700], ['Credit', '5', 300]]); assert.equal(left.advanceBalance, 500); assert.equal(left.deduction.kind, 'none');
  assert.deepEqual(pay({ deduction: { kind: 'penalty', amount: 100 } })[0], [['Debit', '2', 5000], ['Credit', '6', 4900], ['Credit', '7', 100]]);
  assert.deepEqual(pay({ type: 'rent', amount: 2000 })[0], [['Debit', '1', 2000], ['Credit', '6', 2000]]);
  const b = bankApp(); assert.equal(b.g.api_payrollAdvance('tok', 'e1', 1000, REQ).recorded, true);
  assert.deepEqual(sidesOf(b.journals[0]), [['Debit', '5', 1000], ['Credit', '6', 1000]]); assert.equal(b.item().advanceBalance, 1800);
});
test('cash-paid lines still credit the cash box and do not need the payable account', () => {
  const a = app(); a.props.QBO_PENALTIES_ACCOUNT_ID = '7'; a.props.QBO_BANK_ACCOUNT_ID = '';
  a.g.api_payrollPay('tok', 'e1'); a.g.api_payrollAdvance('tok', 'e1', 1000, REQ);
  assert.deepEqual(a.journals.map(sidesOf), [[['Debit', '2', 5000], ['Credit', '3', 5000]], [['Debit', '5', 1000], ['Credit', '3', 1000]]]);
  assert.equal(a.g.api_payroll('tok').missing.length, 0);
});
test('a bank-paid line is refused when the payable account is empty or is the bank itself', () => {
  for (const [id, msg] of [['', /QBO_PAYROLL_PAYABLE_ACCOUNT_ID/], ['4', /البنك أو الصندوق/], ['3', /البنك أو الصندوق/]]) {
    const a = bankApp({ QBO_PAYROLL_PAYABLE_ACCOUNT_ID: id });
    assert.match(a.g.api_payrollPay('tok', 'e1').error, msg); assert.match(a.g.api_payrollAdvance('tok', 'e1', 10, REQ).error, msg);
    assert.equal(a.journals.length, 0); assert.equal(a.item().advanceBalance, 800);
  }
  assert.deepEqual(Array.from(bankApp({ QBO_PAYROLL_PAYABLE_ACCOUNT_ID: '' }).g.api_payroll('tok').missing), ['QBO_PAYROLL_PAYABLE_ACCOUNT_ID']);
});

test('the overview shows the next payroll and never a date before go-live', () => {
  const it = (id, o) => Object.assign({ id, type: 'salary', name: id, amount: 5000, payFrom: 'cash', recurrence: 'monthly', day: 1, advanceBalance: 0, deduction: { kind: 'none' } }, o);
  const next = (now, props, items) => JSON.parse(JSON.stringify(app({ now: now + 'T10:00:00Z', props: Object.assign({ PAYROLL_ITEMS: JSON.stringify(items) }, props) }).run('payNext_()')));
  const items = [it('a', { advanceBalance: 800, deduction: { kind: 'advance', amount: 500 } }), it('b'), it('c', { day: 10 }), it('d', { recurrence: 'manual' })];
  assert.deepEqual(next('2026-12-23', { GO_LIVE_DATE: '2027-01-01' }, items), { date: '2027-01-01', count: 2, total: 9500, due: false });
  assert.deepEqual(next('2027-01-05', { GO_LIVE_DATE: '2027-01-01', PAYROLL_POSTED: '{"2027-01:a":"1"}' }, items), { date: '2027-01-01', count: 1, total: 5000, due: true });
  assert.deepEqual(next('2027-01-05', { PAYROLL_POSTED: '{"2027-01:a":"1","2027-01:b":"2"}' }, items), { date: '2027-01-10', count: 1, total: 5000, due: false });
  assert.deepEqual(next('2026-12-31', { PAYROLL_POSTED: '{"2026-12:b":"2"}' }, [it('b')]), { date: '2027-01-01', count: 1, total: 5000, due: false });
  assert.deepEqual(next('2027-01-20', { GO_LIVE_DATE: '2027-01-15' }, [it('b')]), { date: '2027-01-15', count: 1, total: 5000, due: true });
  assert.equal(next('2027-01-05', {}, []), null);
});
test('pay everything due lists only unpaid monthly lines whose day has come', () => {
  const run = ui(), due = (P, sel) => run(`PAYROLL = ${JSON.stringify(P)}; PAY_MONTH = '${sel || ''}'; dueItems().map(x => x.id)`).join();
  const it = (id, o) => Object.assign({ id, type: 'salary', amount: 10, recurrence: 'monthly', day: 1 }, o);
  const P = { period: '2027-01', prevPeriod: '2026-12', today: '2027-01-05', paid: { b: '9' }, prevPaid: { a: '8' },
    items: [it('r', { type: 'rent' }), it('a'), it('b'), it('late', { day: 20 }), it('hand', { recurrence: 'manual' }), it('zero', { amount: 0 })] };
  assert.equal(due(P), 'a,r'); assert.equal(due(P, '2026-12'), 'b,late,r');
  assert.equal(due(Object.assign({}, P, { today: '' })), '');
  assert.equal(app().g.api_payroll('tok').today, '2027-01-10');
});
test('the next schedule is the nearest one still switched on', () => {
  const run = ui(), j = (id, hour, enabled) => ({ id, triggers: [{ type: 'daily', hour, enabled }] });
  const n = (now, jobs) => run(`nextSched(${JSON.stringify(jobs)}, '${now}')`), J = [j('po', 15, true), j('gads', 10, true), j('products', 3, false)];
  assert.equal(n('2026-12-31 12:00:00', J).time, '2026-12-31 15:00:00'); assert.equal(n('2026-12-31 12:00:00', J).id, 'po');
  assert.equal(n('2026-12-31 15:20:00', J).time, '2027-01-01 10:00:00'); assert.equal(n('2026-12-31 12:00:00', [J[2]]), null);
});

/* ---------- حالة التشغيل ---------- */
test('run status follows the failure count', () => {
  const a = app(), st = r => { a.g.fake = () => r; return a.run("runLogged_('products','manual','x',fake).status"); };
  assert.equal(st({ created: 0, updated: 0, noChanges: 0, skipped: 0, failed: 9 }), 'error');
  assert.equal(st({ created: 1, updated: 0, noChanges: 3, skipped: 0, failed: 2 }), 'warn');
  assert.equal(st({ created: 1, updated: 0, noChanges: 3, skipped: 4, failed: 0 }), 'ok');
  assert.equal(st({ ok: false, processed: [], failed: [{ transfer: 'T1' }] }), 'error');
  assert.equal(st({ created: 1, updated: 0, noChanges: 0, failed: 0, timedOut: true }), 'warn');
});

/* ---------- الدخول ---------- */
const tryPw = (a, pw, dev) => { try { return a.g.api_login(pw, dev); } catch (e) { return String(e.message); } };
test('a stranger locking the login does not lock a known device', () => {
  const a = app(), mine = 'a'.repeat(32), good = 'correct horse battery';
  assert.match(tryPw(a, good, mine), /^[0-9a-f-]{72}$/);
  for (let i = 0; i < 8; i++) tryPw(a, 'bad', 'b'.repeat(32));
  assert.match(tryPw(a, good, 'c'.repeat(32)), /15/);
  assert.match(tryPw(a, good, mine), /^[0-9a-f-]{72}$/);
  a.g.unlockLogin(); assert.match(tryPw(a, good, 'c'.repeat(32)), /^[0-9a-f-]{72}$/);
});
test('a known device is limited to 5 wrong attempts too', () => {
  const a = app(), mine = 'a'.repeat(32), good = 'correct horse battery';
  tryPw(a, good, mine); for (let i = 0; i < 5; i++) tryPw(a, 'bad', mine);
  assert.match(tryPw(a, good, mine), /15/);
});

/* ---------- أوامر الشراء ---------- */
const line = i => ({ acceptedQuantity: 2, inventoryItem: { sku: 'S' + i, unitCost: { amount: '1' }, variants: { nodes: [{ title: 'Default Title', product: { title: 'P' + i } }] } } });
function shipments(total) {   // شحنة فيها 250 صنف على 3 صفحات، وشحنة تانية في صفحة شحنات تانية
  const all = Array.from({ length: 250 }, (_, i) => line(i));
  const page = o => ({ nodes: all.slice(o, o + 100), pageInfo: { hasNextPage: o + 100 < 250, endCursor: String(o + 100) } });
  return (q, v) => {
    if (/inventoryShipment\(/.test(q)) return { inventoryShipment: { lineItems: page(Number(v.after)) } };
    return { inventoryTransfer: { shipments: v.after
      ? { pageInfo: { hasNextPage: false }, nodes: [{ id: 'b', name: 'B', totalAcceptedQuantity: 2, lineItems: { nodes: [line(999)], pageInfo: { hasNextPage: false } } }] }
      : { pageInfo: { hasNextPage: true, endCursor: 'x' }, nodes: [{ id: 'a', name: 'A', totalAcceptedQuantity: total, lineItems: page(0) }] } } };
  };
}
const P = 'PropertiesService.getScriptProperties()';
test('all lines of a large transfer are read', () => {
  const a = app({ shopify: shipments(500) }), items = a.run(`getTransferItems_(${P}, 't', 'id')`);
  assert.equal(items.length, 251); assert.equal(items.reduce((s, i) => s + i.qty, 0), 502);
});
test('an incomplete read stops instead of billing short', () => {
  const a = app({ shopify: shipments(600) });
  assert.throws(() => a.run(`getTransferItems_(${P}, 't', 'id')`), /500 of 600/);
});
test('transfers older than the latest 50 come back only if received since go-live', () => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({ id: 't' + i, name: '#T' + i, status: 'TRANSFERRED',
    shipments: { nodes: [{ dateReceived: i === 55 || i === 3 ? '2027-01-05T10:00:00Z' : '2026-11-01T10:00:00Z' }] } }));
  const shopify = (q, v) => { const o = Number(v.after || 0); return { inventoryTransfers: { nodes: nodes.slice(o, o + 25), pageInfo: { hasNextPage: o + 25 < 60, endCursor: String(o + 25) } } }; };
  const ids = g => Array.from(app({ shopify, props: { GO_LIVE_DATE: g } }).run(`getOlderReceivedTransfers_(${P}, 't')`), t => t.id);
  assert.deepEqual(ids('2027-01-01'), ['t55']); assert.deepEqual(ids(''), []);
});
test('testOne posts nothing before GO_LIVE_DATE', () => {
  const a = app({ now: '2026-12-21T10:00:00Z', props: { GO_LIVE_DATE: '2027-01-01' } });
  assert.throws(() => a.g.testOne(), /GO_LIVE_DATE/); assert.equal(a.urls.length, 0);
});
test('reclassExistingBills only asks for bills since GO_LIVE_DATE', () => {
  const a = app({ props: { GO_LIVE_DATE: '2027-01-01' } }); a.g.reclassExistingBills();
  assert.match(decodeURIComponent(a.urls[0]), /TxnDate >= '2027-01-01'/);
});

/* ---------- نسخ الـ API والواجهة ---------- */
test('API versions are set in one place', () => {
  const all = fs.readdirSync(SRC).map(f => fs.readFileSync(path.join(SRC, f), 'utf8')).join('\n');
  assert.equal((all.match(/graph\.facebook\.com\/v\d/g) || []).length, 0);
  assert.equal((all.match(/'20\d\d-(01|04|07|10)'/g) || []).length, 1);
});
test('the dashboard script parses', () => {
  const h = fs.readFileSync(path.join(SRC, 'Index.html'), 'utf8');
  [...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].forEach(m => new vm.Script(m[1]));
});

/* ---------- رسائل الواجهة ---------- */
// بياخد دوال من سكريبت الواجهة ويشغّلها من غير متصفح
function ui() {
  const h = fs.readFileSync(path.join(SRC, 'Index.html'), 'utf8');
  const pick = (from, to) => { const i = h.indexOf(from), j = h.indexOf(to, i); assert.ok(i > 0 && j > i, from); return h.slice(i, j); };
  const g = vm.createContext({ lsGet: () => null });
  vm.runInContext(pick('const I18N = {', 'function lsGet(') + "let LANG = 'ar', STATE = { now: '2027-01-02 09:00:00' };" + pick('function t(k, ...a)', '// أسماء قصيرة') +
    pick('function human(s){', '// اسم الزرار بدل') +
    "let PAYROLL = null, PAY_MONTH = '';" + pick('const payPeriodSel', 'function setPayMonth(') + pick('function dueItems(', 'const dueRow') + pick('function nextSched(', 'function hours(') + pick('const fmt = ', 'async function loadPayroll') +
    pick('const LABEL = {', 'function helpFor(') + pick('function paidResult(', 'let RCPT') + pick('function connOf(', 'async function testSaved'), g);
  return c => vm.runInContext(c, g);
}
test('known failures say what to do and where to fix it', () => {
  const run = ui(), p = (id, summary, status) => run(`problem(${JSON.stringify(id)}, ${JSON.stringify({ summary, status: status || 'error' })})`);
  assert.equal(p('meta', 'Meta Insights HTTP 400: {"error":{"type":"OAuthException","code":190}}').key, 'META_TOKEN');
  assert.equal(p('bosta', 'Bosta 401: no').key, 'BOSTA_API_KEY');
  assert.equal(p('kashier', 'Kashier 403 on /x page 1: no').key, 'KASHIER_API_KEY');
  assert.equal(p('gads', 'QBO token refresh failed: {"error":"invalid_grant"}').key, 'QBO_REFRESH_TOKEN');
  assert.equal(p('alex', 'Missing script property: ALEX_SHEET_ID').key, 'ALEX_SHEET_ID');
  const sku = p('po', '{"processed":[],"failed":[{"name":"T1","error":"SKUs not found in QBO: A-1, B-2"}]}');
  assert.equal(sku.open, 'products'); assert.match(sku.text, /A-1, B-2\./);
  assert.equal(p('products', 'x', 'stopped').open, 'products');
  const other = p('meta', 'Meta Insights HTTP 500: server'); assert.equal(other.key, undefined); assert.match(other.text, /500/);
});
test('every setting has a readable name in both languages', () => {
  const run = ui(), a = app(), named = run('LABEL');
  a.run('JOBS.concat({ props: SHARED_PROPS })').forEach(j => (j.props || []).filter(k => k !== j.dryKey).forEach(k => {
    assert.ok(named[k] && named[k][0] && named[k][1], k); assert.notEqual(run(`keyLabel('${k}')`), k);
  }));
  assert.match(p_(run, 'Missing script property: ALEX_SHEET_ID'), /جدول مندوب إسكندرية/);
  assert.equal(run("keyLabel('SOMETHING_NEW')"), 'SOMETHING_NEW');
});
const p_ = (run, summary) => run(`problem('alex', ${JSON.stringify({ summary, status: 'error' })}).text`);
test('the paid screen only shows for a payment that was really posted', () => {
  const run = ui(), r = (status, summary) => run(`paidResult(${JSON.stringify({ status, summary })})`);
  const ok = r('ok', '{"id":"e1","qboId":"555","net":4500,"deduction":500}');
  assert.equal(ok.id, '555'); assert.equal(ok.net, 4500); assert.equal(ok.ded, 500);
  assert.equal(r('ok', '{"id":"e1","net":4500,"dry":true}'), null);
  assert.equal(r('error', '{"qboId":"555","net":4500}'), null);
  assert.equal(r('ok', '{"qboId":"555"}'), null);
  assert.equal(r('ok', 'تم'), null); assert.equal(r('ok', 'null'), null);
});
test('changing a connection key knows which connection to test', () => {
  const run = ui(), c = k => run(`connOf('${k}')`);
  assert.equal(c('META_TOKEN'), 'meta'); assert.equal(c('BOSTA_API_KEY'), 'bosta'); assert.equal(c('KASHIER_API_KEY'), 'kashier');
  assert.equal(c('CLIENT_SECRET'), 'shopify'); assert.equal(c('QBO_REFRESH_TOKEN'), 'qbo'); assert.equal(c('QBO_CASH_ACCOUNT_ID'), '');
});
test('the dashboard shows Latin digits and Cairo days', () => {
  const run = ui();
  assert.equal(run('fmt(19500.5)'), '19,500.5');
  assert.equal(run("clock('2027-01-02 15:05:00')"), '3:05 م'); assert.equal(run("clock('2027-01-02 00:05:00')"), '12:05 ص');
  assert.equal(run("dayName('2027-01-02')"), 'اليوم'); assert.equal(run("dayName('2027-01-01 23:59:00')"), 'أمس');
  assert.match(run("dayName('2026-12-20')"), /^20 .*2026$/); assert.match(run("monthName('2026-12')"), /2026$/);
});

/* ---------- تنظيف الواجهة ---------- */
test('every dashboard button and schedule points at a function that exists', () => {
  const a = app();
  a.run('JOBS').forEach(j => {
    j.actions.forEach(x => assert.equal(typeof a.g[x.fn], 'function', x.fn));
    j.triggers.forEach(x => {
      assert.equal(typeof a.g[x.fn], 'function', x.fn);
      const target = String(a.g[x.fn]).match(/cronRun_\('\w+', '(\w+)'\)/)[1];
      assert.equal(typeof a.g[target], 'function', target);
    });
  });
});
test('the Bosta webhook URL comes with the settings, not the overview', () => {
  const a = app({ props: { BOSTA_WEBHOOK_TOKEN: 'tok en' } });
  a.g.ScriptApp = { getProjectTriggers: () => [] };
  const s = a.g.api_settings('tok').sections;
  assert.match(s.find(x => x.id === 'bosta').webhook, /\/exec\?token=tok%20en$/);
  assert.equal(s.find(x => x.id === 'kashier').webhook, null);
  assert.ok(!JSON.stringify(a.g.api_state('tok')).includes('tok%20en'));
});

/* ---------- وضع التجربة ---------- */
test('scripts that were live before stay live until dry run is switched on', () => {
  const a = app(), dry = k => a.run(`dryRun_('${k}')`);
  ['PO_DRY_RUN', 'GADS_DRY_RUN', 'META_DRY_RUN', 'PRODUCTS_DRY_RUN'].forEach(k => {
    assert.equal(dry(k), false, k); a.props[k] = 'true'; assert.equal(dry(k), true, k);
  });
  ['BOSTA_DRY_RUN', 'KASHIER_PAYOUT_DRY_RUN', 'ALEX_DRY_RUN'].forEach(k => {
    assert.equal(dry(k), true, k); a.props[k] = 'false'; assert.equal(dry(k), false, k);
  });
});
test('every script has a dry-run key among its settings and one test action', () => {
  app().run('JOBS').filter(j => j.id !== 'backup' && j.id !== 'suppliers').forEach(j => {   // النسخة الاحتياطية والموردون لا يكتبون في QBO
    assert.ok(j.props.includes(j.dryKey), j.id); assert.equal(j.actions.filter(x => x.dry && !x.extra).length, 1, j.id);
  });
});
const sheet = rows => ({ openById: () => ({ getSpreadsheetTimeZone: () => 'Africa/Cairo', getSheetByName: () => ({ getDataRange: () => ({ getDisplayValues: () => rows, getValues: () => rows }) }) }) });
// جدول جوجل أدز: ورقة GADS (المصروف، دون عناوين) وورقة GADS_TX (تقرير الفوترة). null = الورقة غير موجودة
const TXH = ['Date', 'Type', 'Description', 'Costs', 'Credits', 'Running balance'];
const adsSheet = (spend, tx) => { const tab = rows => rows && { getDataRange: () => ({ getDisplayValues: () => rows.map(r => r.map(String)), getValues: () => rows }) };
  return { openById: () => ({ getSpreadsheetTimeZone: () => 'Africa/Cairo', getSheets: () => [], getSheetByName: n => tab(n === 'GADS' ? spend : tx && [TXH, ...tx]) || null }) }; };
const GADS = [['2027-01-05', 100, 'EGP'], ['2027-01-06', 50.5, 'EGP']];
test('Google Ads: dry run posts and marks nothing, live posts once', () => {
  const a = app({ props: { QBO_GADS_EXPENSE_ACCOUNT_ID: '8', QBO_GADS_CLEARING_ACCOUNT_ID: '9', GADS_DRY_RUN: 'true' } });
  a.g.SpreadsheetApp = adsSheet(GADS, []);
  const r = a.g.gadsSync50Post();
  assert.equal(r.ready, 2); assert.equal(r.total, 150.5); assert.equal(a.journals.length, 0); assert.equal(a.props.GADS_DAYS_PROCESSED, undefined);
  a.props.GADS_DRY_RUN = 'false'; a.g.gadsSync50Post(); a.g.gadsSync50Post();
  assert.equal(a.journals.length, 2);
});
test('Meta: dry run posts nothing', () => {
  const a = app({ props: { META_AD_ACCOUNT_ID: '1', META_TOKEN: 't', META_DRY_RUN: 'true', QBO_META_EXPENSE_ACCOUNT_ID: '1', QBO_META_CLEARING_ACCOUNT_ID: '2' } });
  const old = a.g.UrlFetchApp.fetch;
  a.g.UrlFetchApp.fetch = (u, o) => /facebook/.test(u) ? { getResponseCode: () => 200, getContentText: () => JSON.stringify({ data: [{ date_start: '2027-01-05', spend: '70' }] }) } : old(u, o);
  const r = a.g.metaSpendPost(); assert.equal(r.pending, 1); assert.equal(r.dryRun, true); assert.equal(a.journals.length, 0);
  a.props.META_DRY_RUN = 'false'; a.g.metaSpendPost(); assert.equal(a.journals.length, 1);
});
function poApp(props) {   // تحويل واحد مستلم، ومورد وصنف موجودين في QBO
  const a = app({ props: Object.assign({ PROCESSED: '[]', QBO_INVENTORY_ASSET_ACCOUNT_ID: '60', QBO_INVENTORY_OFFSET_ACCOUNT_ID: '61' }, props) }), posts = [];
  a.run(`getShopifyToken_ = () => 't'; getSuppliersByTransfer_ = () => ({ T: 'Sup' }); getReceivedTransfers_ = () => [{ id: 'T', name: '#T1' }];
    getOlderReceivedTransfers_ = () => []; getTransferItems_ = () => [{ title: 'P', sku: 'S', qty: 2, cost: 5 }]; getTransferReceivedDay_ = () => '2027-01-08';
    qboQuery_ = (p, t, q) => /from Vendor/.test(q) ? { Vendor: [{ Id: '1' }] } : /from Item/.test(q) ? { Item: [{ Id: '7' }] } : {};`);
  const cells = []; a.g.SpreadsheetApp = { flush() {}, openById: () => ({ getSheetByName: () => ({ clearContents() {}, getRange: () => ({ setValues: v => cells.push(v) }) }) }) };
  a.g.UrlFetchApp.fetch = (u, o) => { posts.push(u); a.bodies.push(JSON.parse(o.payload)); return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ Bill: { TxnDate: '2027-01-10', TotalAmt: 10 } }) }; };
  return Object.assign(a, { posts, cells, bodies: [] });
}
test('purchase orders: dry run creates no bill, writes no sheet and leaves the transfer for later', () => {
  const a = poApp({ PO_DRY_RUN: 'true' }), r = a.g.dailyRun();
  assert.deepEqual(Array.from(r.processed), ['#T1']); assert.equal(r.dryRun, true);
  assert.equal(a.posts.length + a.cells.length, 0); assert.equal(a.props.PROCESSED, '[]');
  a.props.PO_DRY_RUN = 'false'; a.g.dailyRun(); assert.equal(a.posts.length, 2); assert.equal(a.props.PROCESSED, '["T"]');
});
test('purchase orders: before go-live the test button marks nothing, the real run still marks', () => {
  const a = poApp({ PO_DRY_RUN: 'true', GO_LIVE_DATE: '2027-02-01' });
  a.g.poDry(); assert.equal(a.props.PROCESSED, '[]');
  a.g.dailyRun(); assert.equal(a.props.PROCESSED, '["T"]'); assert.equal(a.posts.length, 0);
});
test('purchase orders: the bill is dated the day the goods were received', () => {
  const a = poApp(); a.g.dailyRun();
  assert.equal(a.bodies[0].TxnDate, '2027-01-08');
  const b = app({ shopify: () => ({ inventoryTransfer: { shipments: { nodes: [{ dateReceived: '2027-01-03T10:00:00Z' }, { dateReceived: null }, { dateReceived: '2027-01-05T10:00:00Z' }] } } }) });
  assert.equal(b.run(`getTransferReceivedDay_(${P}, 't', 'id')`), '2027-01-05');
});
test('purchase orders: an item without a cost stops the bill and is named', () => {
  const a = poApp(); a.run("getTransferItems_ = () => [{ title: 'P', sku: 'S', qty: 2, cost: 5 }, { title: 'Food', sku: 'F1', qty: 1, cost: 0 }]");
  const r = a.g.dailyRun();
  assert.match(r.failed[0].error, /Food \[F1\]/); assert.equal(a.posts.length, 0); assert.equal(a.props.PROCESSED, '[]');
  assert.match(ui()(`problem('po', ${JSON.stringify({ status: 'error', summary: JSON.stringify(r) })}).text`), /Food \[F1\]/);
});
test('purchase orders: goods received before go-live but read after it get no bill and are reported', () => {
  const a = poApp({ GO_LIVE_DATE: '2027-01-09' }), r = a.g.api_runAction('tok', 'po', 'dailyRun');
  assert.equal(r.status, 'warn'); assert.match(r.summary, /oldReceived.*#T1/); assert.equal(a.posts.length, 0); assert.equal(a.props.PROCESSED, '["T"]');
});

/* ---------- بوسطة وكاشير وميتا ---------- */
const BOSTA = { QBO_BOSTA_CLEARING_ACCOUNT_ID: 'C', QBO_BOSTA_FEES_ACCOUNT_ID: 'F', QBO_COD_ACCOUNT_ID: 'D', QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID: 'U', BOSTA_DRY_RUN: 'false', BOSTA_PAYOUT_START_DATE: '2027-01-01' };
const bostaJe = (amount, extras) => { const a = app({ props: BOSTA });
  a.g.x = [{ transaction_id: 'P1', transaction_date: '2027-01-05T10', amount }, extras, [{ tracking_number: 'T', cash_collected: 500, bosta_fees: 50 }]];
  return a.run('buildBostaPayoutJournal_(x[0], x[1], x[2])').Line.map(l => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount]); };
test('cash on delivery clears from its own account, card payments stay in undeposited funds, and a missing account stops the job', () => {
  assert.ok(bostaJe(450, []).some(l => l[0] === 'Credit' && l[1] === 'D' && l[2] === 500)); assert.ok(!bostaJe(450, []).some(l => l[1] === 'U'));
  const a = app({ props: Object.assign({}, BOSTA, { QBO_COD_ACCOUNT_ID: '' }) }); assert.throws(() => a.run("buildBostaPayoutJournal_({}, [], [])"), /Missing script property: QBO_COD_ACCOUNT_ID/);
  assert.ok(a.run("SHARED_PROPS").indexOf('QBO_COD_ACCOUNT_ID') > -1); assert.match(p_(ui(), 'Missing script property: QBO_COD_ACCOUNT_ID'), /حساب الطلبات النقدية/);
});
test('Bosta: a pickup fee is posted only when it explains the payout exactly', () => {
  const fee = amount => [{ transaction_id: 'X', category: 13, amount }];
  assert.equal(bostaJe(450, []).length, 3);
  assert.deepEqual(Array.from(bostaJe(420, fee(30)).pop()), ['Debit', 'F', 30]);
  assert.deepEqual(Array.from(bostaJe(420, fee(-30)).pop()), ['Debit', 'F', 30]);
  assert.equal(bostaJe(450, fee(30)).length, 3);                                  // متوازن من غيرها
  assert.throws(() => bostaJe(420, fee(25)), /category 13\) = 25/);
  assert.throws(() => bostaJe(480, fee(30)), /does not match/);                    // التحويل أكبر: مش رسم
  assert.throws(() => bostaJe(420, fee(undefined)), /does not match/);
});
test('Bosta: the oldest payout read is reported, not skipped silently', () => {
  const run = (day, props) => { const a = app({ props: Object.assign({}, BOSTA, props) });
    a.g.x = [{ category: 2, transaction_id: 'P1', transaction_date: day + 'T10', amount: 450 }]; a.run('fetchBostaTransactions_ = () => x');
    return a.run('syncBostaPayouts_()').results; };
  assert.match(run('2027-01-05')[0].error, /P1/);
  assert.equal(run('2026-12-30').length, 0); assert.equal(run('2027-01-05', { BOSTA_PAYOUT_P1: '9' }).length, 0);
});
test('Kashier: the oldest payout read is reported, not skipped silently', () => {
  const a = app({ props: { KASHIER_PAYOUT_START_DATE: '2027-01-01', KASHIER_API_URL: 'pay', KASHIER_SETTLEMENTS_URL: 's', KASHIER_PAYMENTS_URL: 'https://k/p' } });
  a.g.x = [{ operation: 'payout', isReflected: true, originReference: 'BT-1', valueDate: '2027-01-05T10:00:00Z', amount: 5, originalAmount: 5 }];
  a.run("kashierFetchList_ = u => u === 'pay' ? x : []");
  assert.match(a.run('kashierSyncPayouts_()').results[0].error, /BT-1/);
});
function metaApp(row) {
  const a = app({ props: { META_AD_ACCOUNT_ID: '1', META_TOKEN: 't', QBO_META_EXPENSE_ACCOUNT_ID: '1', QBO_META_CLEARING_ACCOUNT_ID: '2' } }), old = a.g.UrlFetchApp.fetch;
  a.row = Object.assign({ date_start: '2027-01-05', spend: '70', account_currency: 'EGP' }, row);
  a.g.UrlFetchApp.fetch = (u, o) => /facebook/.test(u) ? { getResponseCode: () => 200, getContentText: () => JSON.stringify({ data: [a.row] }) } : old(u, o);
  return a;
}
test('Meta: another currency stops before posting', () => {
  const a = metaApp({ account_currency: 'USD' });
  assert.throws(() => a.g.metaSpendPost(), /USD/); assert.equal(a.journals.length, 0);
});
test('Meta: a changed day warns until the QuickBooks entry is corrected', () => {
  const a = metaApp(); a.g.metaSpendPost(); assert.equal(a.g.metaSpendPost().changed, undefined);
  a.row.spend = '70.5'; assert.equal(a.g.metaSpendPost().changed, undefined);
  a.row.spend = '90';
  const r = a.g.api_runAction('tok', 'meta', 'metaSpendPost');
  assert.equal(r.status, 'warn'); assert.match(ui()(`human(${JSON.stringify(r.summary)})`), /أيام تغيّر مصروفها بعد ترحيلها: 1/);
  assert.equal(a.g.metaSpendPost().changed[0].booked, 70); assert.equal(a.journals.length, 1);
  a.journals[0].Line.forEach(l => { l.Amount = 90; });
  assert.equal(a.g.metaSpendPost().changed, undefined); assert.equal(JSON.parse(a.props.META_DAY_AMOUNTS)['2027-01-05'], 90);
});

function txApp(events, props) {   // مصروف يوم واحد + أحداث دفع
  const a = app({ props: Object.assign({ META_AD_ACCOUNT_ID: '1', META_TOKEN: 'SECRET1', QBO_META_EXPENSE_ACCOUNT_ID: '11', QBO_META_CLEARING_ACCOUNT_ID: '12', QBO_META_PAYMENT_ACCOUNT_ID: '13', GO_LIVE_DATE: '2027-01-01' }, props) }), old = a.g.UrlFetchApp.fetch;
  a.g.UrlFetchApp.fetch = (u, o) => !/facebook/.test(u) ? old(u, o) : { getResponseCode: () => events instanceof Error && /activities/.test(u) ? 400 : 200, getContentText: () => JSON.stringify(
    /activities/.test(u) ? (events instanceof Error ? { error: { message: events.message } } : { data: events }) : { data: [{ date_start: '2027-01-05', spend: '70', account_currency: 'EGP' }] }) };
  a.pays = () => a.journals.filter(j => /^M[PR]-/.test(j.DocNumber)); return a;
}
const TX = (day, type, v, id, x) => ({ event_time: `2027-01-${day}T10:00:00+0000`, event_type: 'ad_account_billing_' + type, extra_data: JSON.stringify(Object.assign({ currency: 'EGP', new_value: v, transaction_id: id, type: 'payment_amount' }, x)) });
const ID1 = '29864769906541245-29993927030292196', ID2 = '29903313916020172-29849458211405742';
const side = (j, t) => j.Line.find(l => l.JournalEntryLineDetail.PostingType === t).JournalEntryLineDetail.AccountRef.value;
test('Meta payments: each payment posts once to the Google payment account, refunds reversed', () => {
  const a = txApp([TX('06', 'charge', 34530, ID1), TX('06', 'charge', 34530, ID2), TX('06', 'charge', 34530, ID2), TX('07', 'refund', 1, ID1), TX('07', 'charge_failed', 500, 'x')]);
  const r = a.g.metaSpendPost(); assert.equal(r.posted, 1); assert.equal(r.payN, 3); assert.equal(r.paySum, 690.59); assert.equal(r.payError, undefined);
  const [p1, p2, rf] = a.pays(); assert.equal(a.pays().length, 3);
  assert.equal(p1.Line[0].Amount, 345.3); assert.equal(side(p1, 'Debit'), '12'); assert.equal(side(p1, 'Credit'), '13'); assert.equal(p1.TxnDate, '2027-01-06');
  assert.notEqual(p1.DocNumber, p2.DocNumber); assert.ok(p1.PrivateNote.includes(ID1)); a.pays().forEach(j => assert.ok(j.DocNumber.length <= 21));
  assert.match(rf.DocNumber, /^MR-/); assert.equal(side(rf, 'Debit'), '13'); assert.equal(side(rf, 'Credit'), '12');
  assert.match(ui()(`human(${JSON.stringify(JSON.stringify(r))})`), /الدفعات: 3 بإجمالي 690.59/); assert.ok(JSON.stringify(r).length < 200);
  assert.equal(a.g.metaSpendPost().payN, 0); assert.equal(a.pays().length, 3);
  delete a.props.META_TX_PROCESSED; a.g.metaSpendPost(); assert.equal(a.pays().length, 3);   // العلامة ضاعت: QBO نفسه بيمنع التكرار
});
test('Meta payments: dry run and dates before go-live post nothing', () => {
  const a = txApp([TX('06', 'charge', 34530, ID1)], { META_DRY_RUN: 'true' }), r = a.g.metaSpendPost();
  assert.equal(r.payN, 1); assert.equal(a.journals.length, 0); assert.equal(a.props.META_TX_PROCESSED, undefined);
  const b = txApp([TX('06', 'charge', 34530, ID1)], { GO_LIVE_DATE: '2027-01-07' });
  assert.equal(b.g.metaSpendPost().payN, 0); assert.equal(b.journals.length, 0);
});
test('Meta payments: a payment problem warns but never stops the spend', () => {
  [[[TX('06', 'charge', 34530, ID1)], { QBO_META_PAYMENT_ACCOUNT_ID: '' }], [[TX('06', 'charge', 34530, ID1, { currency: 'USD' })]], [new Error('no access SECRET1')]].forEach(([ev, props]) => {
    const a = txApp(ev, props), r = a.g.api_runAction('tok', 'meta', 'metaSpendPost');
    assert.equal(r.status, 'warn'); assert.ok(/payError/.test(r.summary)); assert.ok(!/SECRET/.test(JSON.stringify(r)));
    assert.equal(a.journals.length, 1); assert.equal(a.journals[0].DocNumber, 'META-2027-01-05');
  });
  const a = txApp([TX('06', 'charge', 34530, ID1)], { QBO_META_PAYMENT_ACCOUNT_ID: '' }); a.g.api_runAction('tok', 'meta', 'metaSpendPost');
  assert.equal(ui()(`problem('meta', ${JSON.stringify(JSON.parse(a.props.APP_LAST_meta))})`).key, 'QBO_META_PAYMENT_ACCOUNT_ID');
});
test('Meta payments: unknown or incomplete events are reported, not posted', () => {
  const a = txApp([TX('06', 'chargeback', 100, ID1), TX('06', 'charge', undefined, ID2)]), r = a.g.api_runAction('tok', 'meta', 'metaSpendPost');
  assert.equal(a.pays().length, 0); assert.equal(r.status, 'warn'); assert.match(r.log, /chargeback/);
  const b = txApp([{ event_time: '2027-01-06T10:00:00+0000', event_type: 'add_funding_source', extra_data: '{}' }]); assert.equal(b.g.api_runAction('tok', 'meta', 'metaSpendPost').status, 'ok');
});
test('the payment account shows under both Google and Meta', () => {
  const s = app().g.api_settings('tok').sections, has = id => s.find(x => x.id === id).items.some(p => p.key === 'QBO_META_PAYMENT_ACCOUNT_ID');
  assert.ok(has('gads') && has('meta'));
});
function payApp(pages) {   // كل رد من ميتا صفحة، والرابط التالي فيه الرمز زي الحقيقي
  const a = app({ props: { META_AD_ACCOUNT_ID: '1', META_TOKEN: 'SECRET|1' } }); a.meta = [];
  a.g.UrlFetchApp.fetch = u => { assert.match(u, /facebook/); a.meta.push(u); const r = pages[a.meta.length - 1]; if (r instanceof Error) throw r;
    return { getResponseCode: () => r.code || 200, getContentText: () => JSON.stringify(r) }; };
  return a;
}
test('Meta payments test: reads every page, shows the raw data and writes nothing', () => {
  const ev = (type, extra) => ({ event_time: '2027-01-05T10:00:00+0000', event_type: type, extra_data: extra });
  const a = payApp([{ data: [ev('update_ad_set_budget', '{}'), ev('ad_account_billing_charge', '{"currency":"EGP","new_value":123456,"transaction_id":"9-8"}')], paging: { next: 'https://graph.facebook.com/next?access_token=SECRET|1' } },
    { data: [], paging: { next: 'https://graph.facebook.com/next2' } }, { data: [ev('ad_account_billing_charge', 'not json'), ev('ad_account_billing_refund')] }]);
  const before = JSON.stringify(a.props), r = a.g.metaPaymentsTest(), log = a.g.Logger.getLog();
  assert.equal(JSON.stringify(a.props), before); assert.equal(a.journals.length, 0); assert.equal(a.meta.length, 3);
  assert.equal(r.metaCharges, 2); assert.equal(r.withAmount, 1); assert.equal(r.partial, undefined);
  assert.match(log, /1234\.56 EGP/); assert.match(log, /"transaction_id":"9-8"/); assert.match(log, /not json/); assert.match(log, /billing_refund/); assert.ok(!/SECRET/.test(log));
  assert.match(ui()(`human(${JSON.stringify(JSON.stringify(r))})`), /ظهر المبلغ في: 1/);
});
test('Meta payments test: an error never shows the token', () => {
  [new Error('Address unavailable: https://x?access_token=SECRET%7C1'), { code: 400, error: { message: 'bad SECRET|1' } }].forEach(p => {
    assert.throws(() => payApp([p]).g.metaPaymentsTest(), e => /Meta activities/.test(e.message) && !/SECRET/.test(e.message));
  });
});
test('Meta payments test: the button shows in settings beside the main test', () => {
  const s = app().g.api_settings('tok').sections.find(x => x.id === 'meta');
  assert.equal(s.test, 'metaSpendDry'); assert.equal(s.extra.length, 1); assert.equal(s.extra[0].fn, 'metaPaymentsTest');
});

/* ---------- المواعيد وفحص الاتصالات ---------- */
function trigApp(fns, props) {
  const a = app({ props }); a.trg = fns.slice();
  const b = fn => { const o = { timeBased: () => o, everyDays: () => o, onWeekDay: () => o, atHour: () => o, inTimezone: () => o, create: () => { a.trg.push(fn); } }; return o; };
  a.g.ScriptApp = { WeekDay: { FRIDAY: 'FRI' }, getProjectTriggers: () => a.trg.map(fn => ({ fn, getHandlerFunction: () => fn, getUniqueId: () => fn, getEventType: () => 'CLOCK' })),
    newTrigger: b, deleteTrigger: x => { a.trg = a.trg.filter(f => f !== x.fn); } };
  a.job = (s, id) => (s || a.g.api_state('tok')).jobs.find(j => j.id === id);
  return a;
}
test('a daily schedule that stopped running is reported', () => {
  const a = trigApp(['cron_gads'], { APP_LAST_gads: '{"time":"2027-01-10 09:00:00","status":"ok","summary":"x"}' });
  assert.equal(a.job(null, 'gads').last.status, 'ok');                 // أول مرة: العد بيبدأ دلوقتي
  a.now = new Date('2027-01-11T11:00:00Z'); assert.equal(a.job(null, 'gads').last.status, 'ok');
  a.now = new Date('2027-01-11T13:00:00Z'); const L = a.job(null, 'gads').last; assert.equal(L.status, 'late');
  assert.equal(a.job(null, 'meta').last, null);                       // موعده مقفول
  assert.match(ui()(`problem('gads', ${JSON.stringify(L)}).text`), /لم يعمل الموعد/);
  assert.equal(a.job(a.g.api_hideAlert('tok', 'gads', L.time, 'done'), 'gads').hidden, true);
  a.now = new Date('2027-01-12T13:00:00Z'); assert.equal(a.job(null, 'gads').hidden, false);   // لسه واقف: يظهر تاني يوم
  a.run('gadsSync50Post = () => "x"; cron_gads()'); assert.equal(a.job(null, 'gads').last.status, 'ok');
  a.now = new Date('2027-01-14T13:00:00Z'); assert.equal(a.job(null, 'gads').last.status, 'late');
  assert.equal(a.job(a.g.api_setTrigger('tok', 'cron_gads', true, 5), 'gads').last.status, 'ok');
});
test('the daily connection check turns itself on once and stays off when switched off', () => {
  const a = trigApp([], { APP_BACKUP_AUTO: '1' }), s = a.g.api_state('tok');
  assert.equal(s.healthAuto, true); assert.deepEqual(a.trg, ['cron_health']); assert.equal(a.g.api_state('tok').others.length, 0);
  assert.equal(a.g.api_setTrigger('tok', 'cron_health', false).healthAuto, false);
  assert.equal(a.g.api_state('tok').healthAuto, false); assert.deepEqual(a.trg, []);
  a.run("healthRun_ = () => { throw new Error('x'); }; cron_health()");
});
test('a failed connection can be hidden until the next check', () => {
  const H = time => JSON.stringify({ time, checks: [{ id: 'bosta', status: 'error' }, { id: 'setup', status: 'warn' }] });
  const a = trigApp([], { APP_HEALTH: H('T1') });
  assert.equal(a.g.api_state('tok').healthHidden, false);
  assert.equal(a.g.api_hideAlert('tok', 'health', 'T1', 'done').healthHidden, true);
  a.props.APP_HEALTH = H('T2'); assert.equal(a.g.api_state('tok').healthHidden, false);
});
test('a test run cannot post and always switches itself off', () => {
  const a = app();
  assert.throws(() => a.run("withDry_(() => qboPost_('journalentry', {}))"), /Test run/);
  assert.equal(a.run('FORCE_DRY'), false); assert.equal(a.journals.length, 0);
});
test('a test run is logged but does not replace the last real run', () => {
  const a = app({ props: { APP_LAST_payroll: '{"time":"x","status":"error"}' } });
  a.g.api_runAction('tok', 'payroll', 'payrollPreview');
  assert.equal(JSON.parse(a.props.APP_LAST_payroll).status, 'error');
});

/* ---------- محتاج انتباهك ---------- */
test('done hides one run, forget hides the same problem until it changes or is fixed', () => {
  const a = app(); a.g.ScriptApp = { getProjectTriggers: () => [] };
  const last = (time, status, summary) => { a.props.APP_LAST_gads = JSON.stringify({ time, status, summary }); };
  const hidden = s => (s || a.g.api_state('tok')).jobs.find(j => j.id === 'gads').hidden;
  last('2027-01-10 01:00:00', 'error', 'A');
  assert.equal(hidden(), false);
  assert.equal(hidden(a.g.api_hideAlert('tok', 'gads', '2027-01-09 01:00:00', 'done')), false);   // قديم: مش بيخفي الأحدث
  assert.equal(hidden(a.g.api_hideAlert('tok', 'gads', '2027-01-10 01:00:00', 'done')), true);
  last('2027-01-10 02:00:00', 'error', 'A'); assert.equal(hidden(), false);
  a.g.api_hideAlert('tok', 'gads', '2027-01-10 02:00:00', 'forget');
  last('2027-01-10 03:00:00', 'error', 'A'); assert.equal(hidden(), true);
  last('2027-01-10 04:00:00', 'error', 'B'); assert.equal(hidden(), false);
  a.g.fake = () => 'fine'; a.run("runLogged_('gads','manual','gadsSync50Post',fake)"); assert.equal(a.props.APP_HIDDEN, '{}');
  assert.throws(() => a.g.api_hideAlert('bad', 'gads', 'x', 'done'), /AUTH/);
});

/* ---------- المشتريات: مفيش رقم حساب افتراضي ---------- */
test('purchase orders: a missing inventory account stops before any bill is created', () => {
  const a = poApp({ QBO_INVENTORY_OFFSET_ACCOUNT_ID: '' }), r = a.g.dailyRun();
  assert.match(r.failed[0].error, /QBO_INVENTORY_OFFSET_ACCOUNT_ID/); assert.equal(a.posts.length, 0);
});

/* ---------- الشركة والحسابات المحفوظة ---------- */
const ACC = (Id, Name, AccountType, CurrentBalance) => ({ Id, Name, AccountType, CurrentBalance });
test('the account review finds IDs that are missing or belong to another kind of account', () => {
  const a = app();
  a.qbo.Account = [ACC('1', 'Rent', 'Expense'), ACC('2', 'Sales', 'Income'), ACC('3', 'Cash', 'Bank'), ACC('4', 'Bank', 'Bank')];
  const by = {}; a.g.api_accountsCheck('tok').forEach(x => { by[x.key] = x; });
  assert.equal(by.QBO_RENT_EXPENSE_ACCOUNT_ID.status, 'ok'); assert.equal(by.QBO_SALARY_EXPENSE_ACCOUNT_ID.status, 'type'); assert.equal(by.QBO_SALARY_EXPENSE_ACCOUNT_ID.name, 'Sales');
  assert.equal(by.QBO_ADVANCES_ACCOUNT_ID.status, 'missing'); assert.equal(by.QBO_PENALTIES_ACCOUNT_ID.status, 'empty');
  assert.ok(by.KASHIER_FEES_ACC_ID && !by.META_AD_ACCOUNT_ID);
});

/* ---------- الخزنة ---------- */
const CASHP = { CASH_DRY_RUN: 'false', QBO_CASH_DIFF_ACCOUNT_ID: '9' };
const cashApp = (props, now) => { const a = app({ now, props: Object.assign({}, CASHP, props) }); a.qbo.Account = [ACC('3', 'Cash', 'Bank', 1000)]; return a; };
const sides = j => j.Line.map(l => [l.JournalEntryLineDetail.PostingType[0], l.JournalEntryLineDetail.AccountRef.value, l.Amount].join(' ')).join(' | ');
const plain = x => JSON.parse(JSON.stringify(x));
test('cash count: dry by default, blocked before go-live, and refuses bad input', () => {
  const a = cashApp({ CASH_DRY_RUN: '' }); a.g.api_cashCount('tok', 940, REQ); const r = a.g.api_cashAdjust('tok', REQ);
  assert.equal(r.recorded, true); assert.equal(r.qboId, ''); assert.equal(r.state.counts[0].q, '');
  const b = cashApp({ GO_LIVE_DATE: '2027-02-01' }); b.g.api_cashCount('tok', 940, REQ); assert.throws(() => b.g.api_cashAdjust('tok', REQ), /2027-02-01/);
  assert.throws(() => a.g.api_cashCount('tok', 'x', REQ2)); assert.throws(() => a.g.api_cashCount('tok', 5, 'x')); assert.throws(() => a.g.api_cashCount('bad', 5, REQ2), /AUTH/);
  assert.equal(a.journals.length + b.journals.length, 0);
});
test('the app cannot record expenses, partner movements or supplier payments', () => {
  const a = app(), api = a.run('UI_API'), names = Array.isArray(api) ? api : Object.keys(api);
  assert.deepEqual(plain(names.filter(n => /cash|suppl/i.test(n)).sort()), ['api_cashAdjust', 'api_cashBox', 'api_cashCount', 'api_suppliers']);
  ['api_cashMove', 'api_cashSetup', 'api_supplierPay'].forEach(n => assert.equal(a.g[n], undefined, n));
});
test('cash count: the difference is computed, posted once, and only while the balance is unchanged', () => {
  const a = cashApp(); let s = a.g.api_cashCount('tok', 940, REQ); a.g.api_cashCount('tok', 940, REQ);
  assert.equal(JSON.parse(a.props.CASH_COUNTS).length, 1); assert.equal(s.counts[0].x, -60); assert.equal(a.journals.length, 0);
  a.qbo.Account[0].CurrentBalance = 900; let r = a.g.api_cashAdjust('tok', REQ); assert.equal(r.recorded, false); assert.match(r.error, /أعد العدّ/);
  a.qbo.Account[0].CurrentBalance = 1000; r = a.g.api_cashAdjust('tok', REQ); assert.equal(r.recorded, true);
  assert.equal(sides(a.journals[0]), 'D 9 60 | C 3 60'); assert.equal(r.state.counts[0].q, '100');
  assert.throws(() => a.g.api_cashAdjust('tok', REQ)); assert.equal(a.journals.length, 1);
  a.g.api_cashCount('tok', 1010, REQ2); assert.throws(() => a.g.api_cashAdjust('tok', REQ)); a.g.api_cashAdjust('tok', REQ2); assert.equal(sides(a.journals[1]), 'D 3 10 | C 9 10');
  assert.throws(() => a.g.api_cashCount('tok', '', 'c'.repeat(16))); a.g.api_cashCount('tok', 0, 'c'.repeat(16));
});
test('cash count: a posted difference whose reply was lost is not posted twice', () => {
  const a = cashApp(); a.g.api_cashCount('tok', 940, REQ); a.g.api_cashAdjust('tok', REQ);
  const l = JSON.parse(a.props.CASH_COUNTS); l[0].q = ''; a.props.CASH_COUNTS = JSON.stringify(l); a.qbo.Account[0].CurrentBalance = 940;
  assert.equal(a.g.api_cashAdjust('tok', REQ).recorded, true); assert.equal(a.journals.length, 1);
});

/* ---------- الموردين ---------- */
const bill = (Id, v, TxnDate, TotalAmt, Balance) => ({ Id, DocNumber: 'T' + Id, VendorRef: { value: v }, TxnDate, TotalAmt, Balance });
const supApp = () => { const a = app();
  a.qbo.Vendor = [{ Id: '1', DisplayName: 'أ', Balance: 350 }, { Id: '2', DisplayName: 'ب', Balance: 500 }, { Id: '3', DisplayName: 'صفر', Balance: 0 }];
  a.qbo.Bill = [bill('12', '1', '2027-01-05', 200, 200), bill('11', '1', '2027-01-02', 300, 100), bill('13', '2', '2027-01-03', 400, 400)]; return a; };
test('suppliers: lists open balances with the oldest bill first, and writes nothing', () => {
  const a = supApp(), l = a.g.api_suppliers('tok').list;
  assert.deepEqual(plain(l.map(v => [v.id, v.bal, v.open, v.bills.map(b => b.id).join()])), [['2', 500, 400, '13'], ['1', 350, 300, '11,12']]);
  a.g.suppliersCheck(); assert.equal(a.journals.length, 0); assert.throws(() => a.g.api_suppliers('bad'), /AUTH/);
});

/* ---------- النسخة الاحتياطية ---------- */
function backupApp(props) {
  const a = app({ props }); a.tabs = [];
  const tab = name => { const s = { name, rows: [], getName: () => name, setFrozenRows() {}, getLastRow: () => s.rows.length,
    getRange: (r, c, n) => ({ setNumberFormat() {}, setValues: v => { s.rows = v.map(x => x.map(String)); }, getDisplayValues: () => s.rows.slice(r - 1, r - 1 + n) }) }; return s; };
  const ss = { getId: () => 'BK', getUrl: () => 'u', getSheets: () => a.tabs, getSheetByName: n => a.tabs.find(s => s.name === n) || null,
    insertSheet: (n, i) => { const s = tab(n); a.tabs.splice(i, 0, s); return s; }, deleteSheet: s => { a.tabs = a.tabs.filter(x => x !== s); } };
  a.g.SpreadsheetApp = { create: () => { a.made = (a.made || 0) + 1; return ss; }, openById: id => { if (id !== 'BK') throw new Error('x'); return ss; } };
  a.g.DriveApp = { searchFiles: () => ({ hasNext: () => !!a.made, next: () => ({ getId: () => 'BK' }) }) };
  return a;
}
test('backup: holds payroll and markers but no secret, session or unknown key', () => {
  const a = backupApp({ QBO_CLIENT_SECRET: 'SEC1', QBO_REFRESH_TOKEN: 'SEC2', META_TOKEN: 'SEC3', OLD_API_THING: 'SEC4', APP_PASSWORD_HASH: 'SEC5', KASHIER_API_URL: 'https://x/?token=SEC6', PROCESSED: '["T"]', GO_LIVE_DATE: '2027-01-01' });
  a.run('SECRET_KEYS').forEach(k => { a.props[k] = a.props[k] || 'SEC7'; });
  a.g.backupNow(); const txt = JSON.stringify(a.tabs[0].rows);
  assert.ok(!/SEC\d|battery/.test(txt), txt); ['PAYROLL_ITEMS', 'PROCESSED', 'GO_LIVE_DATE', 'QBO_CASH_ACCOUNT_ID'].forEach(k => assert.ok(txt.includes(k), k));
  for (let i = 0; i < 14; i++) a.g.backupNow(); assert.equal(a.tabs.length, 12); assert.equal(a.made, 1);
  delete a.props.APP_BACKUP_SHEET_ID; assert.equal(a.g.api_backups('tok').list.length, 12);   // بيلاقي الشيت بالاسم
});
test('backup: restoring brings payroll back, never drops a posted marker and fills only empty settings', () => {
  const a = backupApp({ PROCESSED: '["A","B"]', PAYROLL_POSTED: '{"2027-01:e1":"7"}', GO_LIVE_DATE: '2027-01-01', BOSTA_PAYOUT_9: '55' });
  const name = a.g.backupNow().backup, items = a.props.PAYROLL_ITEMS;
  Object.assign(a.props, { PAYROLL_ITEMS: '[]', PROCESSED: '["B","C"]', PAYROLL_POSTED: '{"2027-02:e1":"8"}', GO_LIVE_DATE: '2027-01-02', QBO_BANK_ACCOUNT_ID: '' }); delete a.props.BOSTA_PAYOUT_9;
  const p = plain(a.g.api_backupPreview('tok', name)); assert.deepEqual(p.pay.map(x => x.k), ['back']); assert.deepEqual(p.settings, ['QBO_BANK_ACCOUNT_ID']);
  a.props.PAYROLL_REV = '4'; const r = a.g.api_backupRestore('tok', name);
  assert.equal(a.props.PAYROLL_ITEMS, items); assert.equal(a.props.PAYROLL_REV, '5'); assert.equal(a.props.PROCESSED, '["A","B","C"]'); assert.deepEqual(JSON.parse(a.props.PAYROLL_POSTED), { '2027-01:e1': '7', '2027-02:e1': '8' });
  assert.equal(a.props.BOSTA_PAYOUT_9, '55'); assert.equal(a.props.GO_LIVE_DATE, '2027-01-02'); assert.equal(a.props.QBO_BANK_ACCOUNT_ID, '4');
  assert.ok(a.tabs.find(s => s.name === r.before).rows.some(x => x[0] === 'PAYROLL_ITEMS' && x[1] === '[]'));
  assert.equal(a.g.api_backupPreview('tok', name).changes, 0); assert.throws(() => a.g.api_backupRestore('tok', 'x')); assert.throws(() => a.g.api_backupRestore('bad', name), /AUTH/);
});
test('the weekly backup turns itself on once and is late only after a week', () => {
  const a = trigApp([]); a.g.api_state('tok'); assert.deepEqual(a.trg, ['cron_health', 'cron_backup']);
  a.now = new Date('2027-01-16T10:00:00Z'); assert.equal(a.job(null, 'backup').last, null);
  a.now = new Date('2027-01-18T10:00:00Z'); assert.equal(a.job(null, 'backup').last.status, 'late');
  a.g.api_setTrigger('tok', 'cron_backup', false, 5); a.g.api_state('tok'); assert.deepEqual(a.trg, ['cron_health']);
});

/* ---------- المخزون ---------- */
// variants: [sku, [كمية كل موقع، و null = شوبيفاي رجّع quantities فاضية], tracked, bundle] ؛ items: [Id, Sku, QtyOnHand, PurchaseCost, زيادات]. الترحيل بيغيّر QtyOnHand ورصيد 60 زي QBO
function stockApp(variants, items, props, o) {
  o = Object.assign({ received: [], page: 100, value: 1 }, o);
  const a = app({ now: o.now, props: Object.assign({ STOCK_DRY_RUN: 'false', GO_LIVE_DATE: '2027-01-01', PROCESSED: '[]', QBO_STOCK_OPENING_ACCOUNT_ID: '120', QBO_STOCK_ADJUST_ACCOUNT_ID: '167', QBO_ASSET_ACCOUNT_ID: '60' }, props),
    shopify: (q, v) => {
      if (/inventoryTransfers/.test(q)) return { inventoryTransfers: { nodes: o.partial || [] } };
      const at = Number(v.after || 0), end = at + o.page;
      return { productVariants: { pageInfo: { hasNextPage: end < variants.length, endCursor: String(end) }, nodes: variants.slice(at, end).map(x => ({ sku: x[0], requiresComponents: !!x[3], title: 'Default Title', product: { title: 'P ' + x[0] },
        inventoryItem: { tracked: x[2] !== false, inventoryLevels: { pageInfo: { hasNextPage: false }, nodes: x[1].map(n => ({ quantities: n === null ? [] : [{ quantity: n }] })) } } })) } };
    } });
  a.variants = variants; a.docs = []; a.reqs = [];
  a.qbo.Item = items.map(i => Object.assign({ Id: i[0], Name: i[1], Sku: i[1], QtyOnHand: i[2], PurchaseCost: i[3], Type: 'Inventory', Active: true }, i[4]));
  a.qbo.Account = [{ Id: '60', CurrentBalance: 0 }];
  a.run(`getShopifyToken_ = pqShopifyToken_ = () => 't'; getSuppliersByTransfer_ = () => ({ T: 'Sup', T2: 'Sup' }); getReceivedTransfers_ = () => ${JSON.stringify(o.received)}; getOlderReceivedTransfers_ = () => [];`);
  const old = a.g.UrlFetchApp.fetch;
  a.g.UrlFetchApp.fetch = (u, q) => {
    if (/\/vendor\?/.test(u)) { const v = Object.assign({ Id: '900' }, JSON.parse(q.payload)); (a.qbo.Vendor = a.qbo.Vendor || []).push(v); return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ Vendor: v }) }; }
    if (/\/reports\/BalanceSheet\?/.test(u)) { const v = o.report ? o.report(a.qbo.Account[0].CurrentBalance) : a.qbo.Account[0].CurrentBalance;
      const row = v ? [{ type: 'Data', ColData: [{ value: 'Inventory', id: '60' }, { value: v.toFixed(2) }] }] : [];
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ Rows: { Row: [{ Header: { ColData: [{ value: 'Assets' }, { value: '' }] }, Rows: { Row: [{ Rows: { Row: row }, Summary: { ColData: [{ value: 'Total' }, { value: v.toFixed(2) }] } }] } }] } }) }; }
    if (!/\/(inventoryadjustment|bill)\?/.test(u)) return old(u, q);
    if (o.failAt === a.docs.length) { o.failAt = -1; return { getResponseCode: () => 400, getContentText: () => 'bad line' }; }
    const d = JSON.parse(q.payload); d.bill = /\/bill\?/.test(u); a.docs.push(d); a.reqs.push(u.match(/requestid=([\w-]+)/)[1]);
    if (o.slow) a.now = new Date(a.now.getTime() + o.slow);
    d.Line.forEach(l => {
      const b = l.ItemBasedExpenseLineDetail, x = l.ItemAdjustmentLineDetail; if (!b && !x) return;
      const it = a.qbo.Item.find(i => i.Id === (b || x).ItemRef.value); it.QtyOnHand += b ? b.Qty : x.QtyDiff;
      a.qbo.Account[0].CurrentBalance += b ? l.Amount * (typeof o.value === 'function' ? o.value(a.docs.length) : o.value) : 0;
    });
    return { getResponseCode: () => 200, getContentText: () => '{}' };
  };
  a.lines = i => a.docs[i].Line.map(l => l.ItemBasedExpenseLineDetail || l.ItemAdjustmentLineDetail).filter(Boolean).map(x => [x.ItemRef.value, x.Qty || x.QtyDiff]);
  a.against = i => { const d = a.docs[i]; return d.bill ? d.Line[d.Line.length - 1].AccountBasedExpenseLineDetail.AccountRef.value : d.AdjustAccountRef.value; };
  a.sync = () => a.g.api_runAction('tok', 'stock', 'stockSync');
  return a;
}
test('stock: a report that QuickBooks updates late is read again instead of stopping the run', () => {
  let late = 0;
  const a = stockApp([['A', [3]]], [['1', 'A', 0, 5]], {}, { report: v => v && late++ < 2 ? 0 : v });
  const r = JSON.parse(a.sync().summary);
  assert.ok(late > 2); assert.ok(!r.off); assert.equal(r.left, 0); assert.ok(a.props.STOCK_OPENING);
});
test('stock: the first sync adds up all locations and posts opening stock, a second press posts nothing', () => {
  const a = stockApp([['A', [6, 10, 1]], ['b', [2]], ['C', [0]]], [['1', 'A', 0, 5], ['2', 'B', 0, 10], ['3', 'C', 0, 1]], {}, { page: 2 });
  const r = JSON.parse(a.sync().summary);
  assert.equal(r.up, 2); assert.equal(r.value, 105); assert.equal(r.opening, true);
  assert.deepEqual(a.lines(0), [['1', 17], ['2', 2]]);
  assert.equal(a.against(0), '120'); assert.equal(a.docs[0].VendorRef.value, '900');
  assert.deepEqual(a.docs[0].Line.map(l => l.Amount), [85, 20, -105]); assert.deepEqual(a.docs[0].Line.slice(0, 2).map(l => l.ItemBasedExpenseLineDetail.UnitPrice), [5, 10]);
  assert.equal(a.docs[0].TxnDate, '2027-01-01'); assert.ok(a.docs[0].DocNumber.length <= 21);
  a.sync(); assert.equal(a.docs.length, 1);
  a.variants[0][1] = [6, 9, 1]; a.variants[1][1] = [5]; a.sync();
  assert.deepEqual(a.lines(1), [['2', 3]]); assert.deepEqual(a.lines(2), [['1', -1]]);
  assert.deepEqual([a.docs[1].bill, a.docs[2].bill], [true, false]); assert.equal(a.qbo.Vendor.length, 1);
  [1, 2].forEach(i => { assert.equal(a.against(i), '167'); assert.equal(a.docs[i].TxnDate, '2027-01-10'); });
});
test('stock: the test button and dry run post nothing and do not mark the opening', () => {
  const a = stockApp([['A', [3]]], [['1', 'A', 0, 5]], { STOCK_DRY_RUN: '' });
  assert.equal(JSON.parse(a.sync().summary).dryRun, true);
  a.props.STOCK_DRY_RUN = 'false'; a.g.stockDry();
  assert.equal(a.docs.length, 0); assert.equal(a.props.STOCK_OPENING, undefined);
});
test('stock: products that cannot be synced are listed, not guessed', () => {
  const a = stockApp([['', [4]], ['0', [0]], ['D', [1]], ['d', [2]], ['E', [3]], ['e', [0]], ['N', [-1]], ['U', [5], false], ['M', [6]], ['OFF', [7]], ['Z', [8]]],
    [['1', 'D', 0, 5], ['2', 'E', 0, 5], ['3', 'N', 0, 5], ['4', 'U', 0, 5], ['5', 'OFF', 0, 5, { Active: false }], ['6', 'Z', 0, 0], ['7', 'GONE', 9, 5]]);
  const r = a.sync(), o = JSON.parse(r.summary);
  assert.deepEqual(a.lines(0), [['2', 3]]);
  assert.equal(o.skip, 8);   // بلا SKU، المكرر مرتين، غير متتبع، غير موجود، غير مفعل، بلا تكلفة، وفي QBO فقط
  assert.match(r.log, /سالبة/); assert.ok(r.summary.length < 200);
  a.qbo.Item.find(i => i.Id === '6').PurchaseCost = 2; a.sync();   // أُضيفت التكلفة: يدخل بحساب أول المدة
  assert.deepEqual(a.lines(1), [['6', 8]]); assert.equal(a.against(1), '120');
  assert.deepEqual(JSON.parse(a.props.STOCK_OPENING).wait, []);
});
test('stock: bundles without on_hand are ignored, any other missing quantity is listed and never read as zero', () => {
  const a = stockApp([[null, [null], true, true], ['BUN', [null], true, true], ['BUN2', [null], true, true], ['A', [3]], ['b', [4, null]], ['C', [null]], ['c', [2]], [null, [null]]],
    [['1', 'A', 0, 5], ['2', 'B', 9, 5], ['3', 'C', 7, 5], ['4', 'BUN', 0, 5], ['5', 'BUN2', 1, 5]]);
  const r = a.sync(), o = JSON.parse(r.summary);
  assert.equal(a.docs.length, 1); assert.deepEqual(a.lines(0), [['1', 3]]);
  assert.equal(o.skip, 5); assert.match(r.log, /P b \[b\].*لم يرسل شوبيفاي/); assert.match(r.log, /BUN2.*عرض مجمّع/); assert.ok(!/BUN\]/.test(r.log));
});
test('stock: nothing posts before go-live, while purchase orders run, or with unbilled goods', () => {
  const V = [['A', [3]]], I = () => [['1', 'A', 0, 5]];
  const early = stockApp(V, I(), {}, { now: '2026-12-31T10:00:00Z' });
  assert.equal(early.sync().status, 'error'); assert.equal(JSON.parse(JSON.stringify(early.g.stockDry())).why, 'early');
  const none = stockApp(V, I(), { GO_LIVE_DATE: '' }); assert.match(none.sync().error, /GO_LIVE_DATE/);
  const busy = stockApp(V, I()); busy.cache.APP_RUN_products = '1';
  assert.equal(busy.sync().status, 'error'); assert.equal(busy.cache.APP_RUN_po, undefined); assert.equal(busy.cache.APP_RUN_products, '1');
  const open = stockApp(V, I(), {}, { received: [{ id: 'T', name: '#T1' }] });
  assert.match(open.sync().error, /#T1/); assert.equal(open.g.stockDry().why, 'po');
  [early, none, busy, open].forEach(a => assert.equal(a.docs.length, 0));
  open.props.PROCESSED = '["T"]'; assert.equal(open.sync().status, 'ok'); assert.equal(open.docs.length, 1);
  const part = stockApp(V, I(), {}, { partial: [{ id: 'T2', name: '#T2', status: 'IN_PROGRESS', shipments: { nodes: [{ dateReceived: '2027-01-08T10:00:00Z' }] } }] });
  assert.equal(part.g.stockDry().partial, 1);
  const acc = stockApp(V, I(), { QBO_STOCK_OPENING_ACCOUNT_ID: '' }); assert.equal(acc.g.stockDry().why, 'acc'); assert.match(acc.sync().error, /QBO_STOCK_OPENING_ACCOUNT_ID/); assert.equal(acc.docs.length, 0);
});
const MANY = Array.from({ length: 90 }, (_, i) => 'S' + i);
const many = o => stockApp(MANY.map(s => [s, [2]]), MANY.map((s, i) => [String(i + 1), s, 0, 5]), {}, o);
test('stock: after an error or a time-out the next press finishes the rest without repeating', () => {
  [{ failAt: 1 }, { slow: 3 * 60 * 1000 }].forEach(o => {
    const a = many(o), r = a.sync();
    if (o.slow) { assert.equal(JSON.parse(r.summary).left, 45); } else assert.match(r.error, /1 من 4.*bad line/);
    assert.equal(a.props.STOCK_OPENING, undefined);
    a.sync();
    assert.ok(a.qbo.Item.every(i => i.QtyOnHand === 2)); assert.equal(new Set(a.reqs).size, a.docs.length); assert.ok(a.props.STOCK_OPENING);
    assert.ok(a.docs.every((d, i) => a.against(i) === '120'));
  });
});
test('stock: cost cents are rounded per line and every document totals zero', () => {
  const a = stockApp([['A', [3]], ['B', [7]]], [['1', 'A', 0, 0.335], ['2', 'B', 0, 127.777]]); a.sync();
  const L = a.docs[0].Line.map(l => l.Amount); assert.ok(Math.abs(L.reduce((s, x) => s + x, 0)) < 0.001); assert.equal(L[1], 894.44);
});
test('stock: the value is checked after every document, and needs the inventory account', () => {
  const a = many({ value: n => n === 2 ? 0.9 : 1 }), r = a.sync();
  assert.equal(a.docs.length, 2); assert.equal(JSON.parse(r.summary).off, true); assert.match(r.log, /المستند رقم 2/);
  const b = stockApp([['A', [3]]], [['1', 'A', 0, 5]], { QBO_ASSET_ACCOUNT_ID: '' }); assert.match(b.sync().error, /QBO_ASSET_ACCOUNT_ID/); assert.equal(b.docs.length, 0);
});
test('stock: opening stops after a small first document when QuickBooks records another value', () => {
  const a = many({ value: 0 }), r = a.sync();
  assert.equal(a.lines(0).length, 5);
  assert.equal(r.status, 'warn'); assert.equal(a.docs.length, 1); assert.equal(JSON.parse(r.summary).off, true); assert.equal(a.props.STOCK_OPENING, undefined);
});
test('stock: the result reads as a sentence', () => {
  const run = ui(), h = o => run(`human(${JSON.stringify(JSON.stringify(o))})`);
  assert.match(h({ stock: 5, up: 3, down: 0, value: 105, skip: 1, left: 0, dryRun: true, why: 'po' }), /^تجربة: منتجات تزيد كميتها: 3.*105.*أوامر الشراء/);
  assert.match(h({ stock: 5, up: 0, down: 0, value: 0, skip: 0, left: 0, dryRun: false }), /متطابقة/);
});

/* ---------- إصلاحات ما قبل الترحيل الفعلي ---------- */
test('the payroll schedule only reminds: it posts nothing and names what is due', () => {
  const a = app({ props: { GO_LIVE_DATE: '2027-01-01' } }); a.run('cron_payroll()');
  const L = JSON.parse(a.props.APP_LAST_payroll);
  assert.equal(a.journals.length, 0); assert.equal(L.status, 'warn'); assert.match(ui()(`human(${JSON.stringify(L.summary)})`), /مستحقة لم تُدفع: 1 .*5,000.*لم يُرحَّل/);
  a.g.api_payrollPay('tok', 'e1'); a.run('cron_payroll()');
  assert.equal(a.journals.length, 1); assert.equal(JSON.parse(a.props.APP_LAST_payroll).status, 'ok');
  const b = app({ now: '2026-12-31T10:00:00Z', props: { GO_LIVE_DATE: '2027-01-01' } }); assert.equal(b.g.payrollRemind().payDue, 0);
});
test('a posting button is refused when the dry-run mode is not the one the screen showed', () => {
  const a = app(); a.g.ContentService = { createTextOutput: s => ({ setMimeType: () => s }), MimeType: {} };
  const ui_ = b => JSON.parse(a.g.uiApi_({ postData: { contents: JSON.stringify(b) } })), pay = { fn: 'api_payrollPay', args: ['tok', 'e1'] };
  for (const b of [pay, Object.assign({ dry: true }, pay)]) assert.match(ui_(b).error, /وضع التجربة تغيّر/);
  assert.match(ui_({ fn: 'api_payrollAdvance', args: ['tok', 'e1', 100, REQ], dry: true }).error, /وضع التجربة/);
  assert.match(ui_({ fn: 'api_runAction', args: ['tok', 'payroll', 'payrollRunDue'], dry: true }).error, /وضع التجربة/);
  assert.match(ui_({ fn: 'api_cashAdjust', args: ['tok', REQ], dry: false }).error, /وضع التجربة/);   // CASH_DRY_RUN فارغ = تجربة
  assert.equal(ui_({ fn: 'api_payrollPay', args: ['bad', 'e1'] }).error, 'AUTH'); assert.equal(a.journals.length, 0);
  assert.equal(ui_({ fn: 'api_runAction', args: ['tok', 'payroll', 'payrollPreview'] }).ok, true);   // زر التجربة لا يحتاج إلى الوضع
  assert.equal(ui_(Object.assign({ dry: false }, pay)).result.status, 'ok'); assert.equal(a.journals.length, 1);
});
test('every posting call in the dashboard sends the mode it showed', () => {
  const h = fs.readFileSync(path.join(SRC, 'Index.html'), 'utf8');
  ['api_payrollPay', 'api_payrollAdvance', 'api_cashAdjust', 'api_noonPost', 'api_alexPost'].forEach(f => { assert.ok(h.includes(`callSeen(dry, '${f}'`), f); assert.ok(!h.includes(`call('${f}'`), f); });
  assert.deepEqual([...h.matchAll(/[^n]\bcall\('api_runAction', TOKEN, ([^)]*)\)/g)].map(m => m[1]), ['j.id, a.preview', 'id, ex ? ex.fn : s.test', "'payroll', 'payrollPreview'", "'backup', 'backupNow'"]);
});
test('cash count: no difference is posted while the books have no opening balance', () => {
  for (const bal of [0, -50]) {
    const a = cashApp(); a.qbo.Account[0].CurrentBalance = bal; a.g.api_cashCount('tok', 42000, REQ);
    assert.throws(() => a.g.api_cashAdjust('tok', REQ), /الرصيد الافتتاحي/); assert.equal(a.journals.length, 0);
  }
});
test('purchase orders: after go-live nothing received since can be marked as processed', () => {
  const a = poApp({ GO_LIVE_DATE: '2027-01-01' });
  assert.throws(() => a.g.markExistingAsProcessed(), /2027-01-01/); assert.equal(a.props.PROCESSED, '[]'); assert.equal(a.run('poMarkLocked_()'), true);
  delete a.props.PROCESSED; a.run("getReceivedTransfers_ = () => ['new', 'old', 'none'].map(id => ({ id, name: id })); getTransferReceivedDay_ = (p, t, id) => ({ new: '2027-01-08', old: '2026-12-20', none: '' })[id]");
  a.g.markExistingAsProcessed(); assert.equal(a.props.PROCESSED, '["old","none"]');
});
test('without a go-live date nothing posts for real, and test runs still work', () => {
  const G = { GO_LIVE_DATE: '' }, miss = /Missing script property: GO_LIVE_DATE/;
  assert.throws(() => poApp(G).g.dailyRun(), miss); assert.throws(() => poApp(G).g.testOne(), miss); assert.throws(() => poApp(G).g.reclassExistingBills(), miss);
  assert.throws(() => txApp([], G).g.metaSpendPost(), miss); assert.throws(() => app({ props: G }).g.gadsSync50Post(), miss);
  assert.throws(() => app({ props: Object.assign({}, BOSTA, G) }).g.runSync(), miss);
  assert.throws(() => app({ props: { GO_LIVE_DATE: '', KASHIER_PAYOUT_START_DATE: '2027-01-01', KASHIER_PAYOUT_DRY_RUN: 'false' } }).g.kashierPayoutRun(), miss);
  const p = app({ props: G }); assert.match(p.g.api_payrollPay('tok', 'e1').error, miss); assert.match(p.g.api_payrollAdvance('tok', 'e1', 10, REQ).error, miss); assert.throws(() => p.g.payrollRunDue(), miss);
  const c = cashApp(G); c.g.api_cashCount('tok', 940, REQ); assert.throws(() => c.g.api_cashAdjust('tok', REQ), miss);
  assert.throws(() => p.run("qboPost_('journalentry', {})"), miss); assert.equal(p.journals.length + c.journals.length, 0);
  assert.equal(poApp(Object.assign({ PO_DRY_RUN: 'true' }, G)).g.dailyRun().dryRun, true);
});
test('Bosta and Kashier say so when the first payout date is missing', () => {
  assert.throws(() => app({ props: Object.assign({}, BOSTA, { BOSTA_PAYOUT_START_DATE: '' }) }).g.bostaDry(), /Missing script property: BOSTA_PAYOUT_START_DATE/);
  assert.throws(() => app().g.kashierDry(), /Missing script property: KASHIER_PAYOUT_START_DATE/);
});
const alexApp = (tot, orders) => { const a = app({ props: { ALEX_SHEET_ID: 'S', ALEX_DRY_RUN: 'false', QBO_COD_ACCOUNT_ID: '109', QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID: '72', QBO_ALEX_SHIPPING_ACCOUNT_ID: '177' } });
  a.g.Utilities.DigestAlgorithm.MD5 = 'md5'; const row = (e, f, g, h) => ['', '', '', '', e, f, g, h, ''];
  a.g.SpreadsheetApp = sheet([row(...tot, ''), row('', 'شحن اجمالي', '', ''), ...orders.map(o => row(o[1], '', '', o[0]))]); return a; };
test('Alexandria: a value that is not a number, or a repeated order, stops the batch', () => {
  assert.throws(() => alexApp(['500', '50', '450'], [['#1', '500'], ['#2', '250 ج']]).g.alexPost(), /#2 ليست رقمًا: "250 ج"/);
  assert.throws(() => alexApp(['1000', '50', '950'], [['#1', '500'], ['1', '500']]).g.alexPost(), /#1 مكرر/);
  const a = alexApp(['500', '50', '450'], [['#1', '500'], ['#2', '']]); a.g.alexPost(); assert.equal(sides(a.journals[0]), 'D 3 450 | D 177 50 | C 109 500');
});
const ALEX3 = [['1519.56', '113.56', '1406'], [['#14685', '673.56'], ['#14690', '665'], ['#14705', '181']]];
test('Alexandria: only the chosen orders are posted with the edited fee, the rest stay for a later batch', () => {
  const a = alexApp(...ALEX3), post = p => a.g.api_alexPost('tok', p);
  let r = post({ orders: ['#14705', '#14690'], fee: 70.5, net: 775.5 }); assert.equal(r.error, '');
  assert.equal(sides(a.journals[0]), 'D 3 775.5 | D 177 70.5 | C 109 665 | C 109 181');
  assert.deepEqual(Array.from(a.g.api_alexBox('tok').batch.orders, o => !!o.posted), [false, true, true]);
  assert.match(post({ orders: ['#14685', '#14690'], fee: 10, net: 1328.56 }).error, /رُحّلت في دفعة سابقة: #14690/);
  assert.match(post({ orders: ['#14690', '#14705'], fee: 70.5, net: 775.5 }).error, /رُحّلت هذه الدفعة من قبل/);
  r = post({ orders: ['#14685'], fee: 0, net: 673.56 }); assert.equal(r.error, '');
  assert.equal(sides(a.journals[1]), 'D 3 673.56 | C 109 673.56'); assert.equal(a.journals.length, 2);
  assert.equal(a.g.api_alexBox('tok').hist[0].cum, 1449.06);
});
test('Alexandria: the server refuses a bad fee, a missing choice, or amounts that differ from the page', () => {
  const a = alexApp(...ALEX3), no = (p, re) => assert.match(a.g.api_alexPost('tok', p).error, re), one = { orders: ['#14705'], fee: 20, net: 161 }, w = x => Object.assign({}, one, x);
  no(w({ fee: '' }), /فارغة/); no(w({ fee: null }), /فارغة/); no(w({ fee: 'x' }), /ليست رقمًا/); no(w({ fee: -5 }), /أقل من صفر/); no(w({ fee: 200 }), /أكبر من التحصيل/);
  no(w({ orders: [] }), /لم تختر/); no(w({ orders: ['#9'] }), /لم تعد في الورقة: #9/); no(w({ net: 181 }), /تغيّرت المبالغ/); no(w({ net: undefined }), /تغيّرت المبالغ/);
  assert.throws(() => a.g.api_alexPost('tok'), /لم تصل/); assert.throws(() => a.g.api_alexPost('bad', one)); assert.equal(a.journals.length, 0);
  a.props.ALEX_DRY_RUN = 'true'; const d = a.g.api_alexPost('tok', one); assert.match(d.log, /DRY .*"Amount":161/); assert.equal(a.journals.length, 0);
  assert.match(a.g.api_alexPreview('tok', one).result, /"net":161/);
  assert.throws(() => a.run("modeCheck_('api_alexPost', ['tok'], false)"), /وضع التجربة تغيّر/);
});
test('Alexandria: a bad row blocks only a batch that includes it', () => {
  const a = alexApp(['500', '50', '450'], [['#1', '500'], ['#2', '250 ج']]);
  assert.match(a.g.api_alexPost('tok', { orders: ['#1', '#2'], fee: 50, net: 450 }).error, /#2 ليست رقمًا/);
  assert.equal(a.g.api_alexPost('tok', { orders: ['#1'], fee: 50, net: 450 }).error, ''); assert.equal(a.journals.length, 1);
});
const gadsApp = (rows, props) => { const a = app({ props: Object.assign({ QBO_GADS_EXPENSE_ACCOUNT_ID: 'E', QBO_GADS_CLEARING_ACCOUNT_ID: 'C', QBO_META_PAYMENT_ACCOUNT_ID: 'P' }, props) });
  a.set = (tx, spend) => { a.g.SpreadsheetApp = adsSheet(spend || [], tx); }; a.set(rows); return a; };
const gPay = (credit, bal, text) => ['Jan 5, 2027', 'Payments', text || 'Manual payment: Visa 4220. A97', '--', credit, bal];
test('Google payments: a new export of the same payment is not posted twice, equal payments are both posted', () => {
  const a = gadsApp([gPay('-EGP1,500.92', 'EGP49.89')]); a.g.gadsSync50Post();
  a.set([gPay('-1500.92', '49.89', 'Payment: Visa')]); assert.equal(a.g.gadsSync50Post().posted, 0); assert.equal(sides(a.journals[0]), 'D C 1500.92 | C P 1500.92');
  a.set([gPay('-1500.92', '49.89'), gPay('-1500.92', '1550.81')]); assert.equal(a.g.gadsSync50Post().posted, 1); assert.equal(a.journals.length, 2);
  const old = gadsApp([gPay('-EGP1,500.92', 'EGP49.89')], { GADS_TX_PROCESSED: JSON.stringify(['PAY|2027-01-05|Payments Manual payment: Visa 4220. A97|1500.92|EGP49.89']) });
  assert.equal(old.g.gadsSync50Post().posted, 0);   // مفتاح بالشكل القديم
});
test('Google: a refund and a credit are posted in the right direction', () => {
  const a = gadsApp([gPay('EGP200.00', 'EGP249.89', 'Refund issued: payment A97'), ['Jan 6, 2027', 'Credits', 'Promotional credit', '--', '-EGP30.00', 'EGP219.89'], gPay('EGP0.00', 'EGP1', 'Monthly charge declined: Visa for 900.00')]);
  a.g.gadsSync50Post(); assert.deepEqual(a.journals.map(sides).sort(), ['D C 30 | C E 30', 'D P 200 | C C 200']);
});
test('Google: a posted day whose spend changed warns until the QuickBooks entry is corrected', () => {
  const a = gadsApp([]), day = v => [['2027-01-05', Number(v), 'EGP']]; a.set([], day(100)); a.g.gadsSync50Post();
  a.set([], day('100.50')); assert.equal(a.g.gadsSync50Post().changed, undefined);
  a.set([], day(180)); const r = a.g.api_runAction('tok', 'gads', 'gadsSync50Post'), txt = ui()(`human(${JSON.stringify(r.summary)})`);
  assert.equal(r.status, 'warn'); assert.match(r.log, /جوجل ليوم 2027-01-05.*GADS-2027-01-05/); assert.match(txt, /لا يوجد جديد.*بعد ترحيلها: 1/); assert.equal(a.journals.length, 1);
  a.set([], day(0)); assert.equal(a.g.gadsSync50Post().changed[0].now, 0);
  a.set([], day(180)); a.journals[0].Line.forEach(l => { l.Amount = 180; }); assert.equal(a.g.gadsSync50Post().changed, undefined);
  assert.equal(JSON.parse(a.props.GADS_DAY_AMOUNTS)['2027-01-05'], 180);
});
test('Bosta and Kashier: a one-piastre rounding gap is posted as its own line, so the entry balances', () => {
  const net = L => Math.round(L.reduce((s, l) => s + (l[0] === 'Debit' ? l[2] : -l[2]), 0) * 100);
  assert.deepEqual(Array.from(bostaJe(450.01, []).pop()), ['Credit', 'F', 0.01]); assert.deepEqual(Array.from(bostaJe(449.99, []).pop()), ['Debit', 'F', 0.01]);
  [450.01, 449.99, 450].forEach(x => assert.equal(net(bostaJe(x, [])), 0)); assert.throws(() => bostaJe(450.02, []), /does not match/);
  const a = app({ props: { KASHIER_QBO_CLEARING_ACC_ID: 'C', KASHIER_FEES_ACC_ID: 'F', QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID: 'U' } });
  [97.01, 96.99, 97].forEach(x => { const je = a.run(`kashierBuildJournal_({ id: 'BT-1', date: '2027-01-05', net: ${x} }, [{ id: 'S', gross: 100, net: 97, fee: 3 }], {})`);
    assert.equal(net(je.Line.map(l => [l.JournalEntryLineDetail.PostingType, '', l.Amount])), 0); });
});
test('Google: spend comes from GADS only, and a payments problem does not stop it', () => {
  const camp = ['Jan 5, 2027', 'Campaigns', 'x', 'EGP99.00', 'EGP0.00', ''], a = gadsApp([]);
  a.set([camp, ['Jan 5, 2027', 'Taxes', 'VAT', 'EGP14.00', 'EGP0.00', ''], gPay('-EGP70.00', '')], [['2026-10-11', 10, 'EGP'], ['2027-01-05', 71.951549, 'EGP'], ['2027-01-05', 80.004, 'EGP'], ['2027-01-10', 5, 'EGP']]);
  a.props.GO_LIVE_DATE = '2027-01-01'; a.g.gadsSync50Post();
  assert.deepEqual(a.journals.map(sides).sort(), ['D C 70 | C P 70', 'D E 14 | C C 14', 'D E 80 | C C 80']);   // الصف الأخير لليوم، دون اليوم الجاري
  a.set(null, [['2027-01-06', 20, 'EGP']]); const r = a.g.gadsSync50Post(); assert.equal(r.posted, 1); assert.match(r.payError, /GADS_TX/);
  assert.match(ui()(`human(${JSON.stringify(JSON.stringify(r))})`), /لم تُقرأ الدفعات/);
  a.set([], [['2027-01-07', 20, 'USD']]); assert.throws(() => a.g.gadsSync50Post(), /USD/);
  a.g.SpreadsheetApp = adsSheet(null, []); assert.throws(() => a.g.gadsSync50Post(), /GADS/);
});
test('Google: a payment pasted late is still posted', () => {
  const a = gadsApp([], { GO_LIVE_DATE: '2027-01-01' }), d = i => new Date(Date.UTC(2027, 0, i)).toISOString().slice(0, 10);
  const spend = Array.from({ length: 80 }, (_, i) => [d(i + 1), 10, 'EGP']); a.now = new Date('2027-03-25T10:00:00Z');
  a.set([], spend); assert.equal(a.g.gadsSync50Post().posted, 80);
  a.set([gPay('-EGP70.00', '')], spend); assert.equal(a.g.gadsSync50Post().posted, 1);
});
function adsScript(rows, costs, now) {   // سكريبت حساب جوجل أدز بورقة وهمية
  const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'google-ads-spend.js'), 'utf8'), q = [];
  const sh = { getLastRow: () => rows.length, appendRow: r => rows.push(r), getRange: (r, c) => ({ getValues: () => rows.map(x => x.slice(0, 2)), setValue: v => { rows[r - 1][c - 1] = v; } }) };
  const g = vm.createContext({ Logger: { log() {} }, SpreadsheetApp: { openById: () => ({ getSheetByName: () => sh, getSpreadsheetTimeZone: () => 'Africa/Cairo' }) },
    Utilities: { formatDate: d => d.toISOString().slice(0, 10) }, AdsApp: { currentAccount: () => ({ getTimeZone: () => 'Africa/Cairo', getCurrencyCode: () => 'EGP' }),
      search: s => { q.push(s); const L = Object.keys(costs).map(d => ({ segments: { date: d }, metrics: { costMicros: String(costs[d] * 1e6) } })); return { hasNext: () => L.length > 0, next: () => L.shift() }; } } });
  vm.runInContext(`{ const D = Date, N = ${Date.parse(now)}; Date = class extends D { constructor(...a) { a.length ? super(...a) : super(N); } }; }`, g);
  rows.forEach(r => { if (r[0] === 'date') r[0] = vm.runInContext(`new Date('${r[3]}')`, g); });
  vm.runInContext(src + '; main()', g); return q;
}
test('Google Ads script: fills missing days, updates changed ones, never duplicates or touches older rows', () => {
  const rows = [['2026-10-11', 10, 'EGP'], ['2026-10-11', 10, 'EGP'], ['date', 100, 'EGP', '2027-01-07T00:00:00Z'], ['2027-01-08', 50, 'EGP'], ['2027-01-05', 7, 'EGP']];
  const costs = { '2027-01-07': 90.5, '2027-01-08': 50, '2027-01-09': 12.41 }, q = adsScript(rows, costs, '2027-01-10T05:30:00Z');
  assert.match(q[0], /BETWEEN '2026-12-06' AND '2027-01-09'/);
  assert.deepEqual(rows.slice(0, 2).map(r => r[1]), [10, 10]); assert.equal(rows[2][1], 90.5); assert.equal(rows[3][1], 50);
  assert.equal(rows[4][1], 7);                                        // جوجل لم ترسل شيئًا لليوم: المبلغ يبقى
  assert.equal(rows.length, 5 + 35 - 3); assert.deepEqual(rows.find(r => r[0] === '2027-01-09'), ['2027-01-09', 12.41, 'EGP']); assert.equal(rows.find(r => r[0] === '2027-01-06')[1], 0);
  const n = rows.length; rows[2][0] = 'date'; adsScript(rows, costs, '2027-01-10T06:30:00Z'); assert.equal(rows.length, n);
});

/* ---------- كشف نون ---------- */
// بيانات مخترعة. الصف: [الكشف أو التحويل, الطلب, تاريخ الطلب, التاريخ, النوع, بيع, عمولة, شحن, شحن محصّل, رسوم طلب, إعلانات, دعم, تحويل]
const NH = 'Contract,Contract Title,Reference Nr,Order Nr,Item Nr,Order Date,Transaction Date,Title,Product Fulltype Code,Family,SKUs,Partner SKUs,Transaction Type,Currency,Net Proceeds,Referral Fee including VAT,Fullfilment & Logistics Fees including VAT,Shipping Credits including VAT,Other Order Fees including VAT,Order Subsidies including VAT,Non-Order Fees including VAT,Non-Order Subsidies including VAT,Others including VAT,Total';
const nrow = (ref, order, od, date, type, m, title) => { const v = Object.assign({ sale: 0, comm: 0, ship: 0, cred: 0, oth: 0, ads: 0, sub: 0, pay: 0 }, m);
  const sum = Math.round(Object.values(v).reduce((a, b) => a + b, 0) * 100) / 100;
  return ['C1', 'NOON-EG', ref, order || 'NA', '""', od || '', date, title || '"Item, ""large"" 2 KG"', '', '', '', '', type, 'EGP', v.sale, v.comm, v.ship, v.cred, v.oth, 0, v.ads, v.sub, v.pay, sum].join(','); };
const nst = d => 'PS-1-EG' + d.replace(/-/g, '');
const nsale = (d, o, amt, od) => [nrow(nst(d), o, od || d, d, 'order', { sale: amt, comm: -amt / 10 }), nrow(nst(d), o, od || d, d, 'order', { ship: -60, cred: 10 }, '"P1,Shipping Fee"')];
const nret = (d, o, amt, od) => [nrow(nst(d), o, od || d, d, 'order_update', { sale: -amt, comm: amt / 10, oth: -15 })];
const nads = (d, amt, sub) => [nrow(nst(d), '', '', d, 'statement_fee', { ads: -amt, sub: sub || 0 }, 'Advertising Fee')];
const npay = (d, amt) => [nrow(d + ' Bank Transfer', '', '', d, 'payment', { pay: -amt }, 'Payment Disbursal')];
const ncsv = (...rows) => '\uFEFF' + [NH, ...rows.flat()].join('\r\n') + '\r\n';
const nord = (nr, total, day, o) => Object.assign({ name: '#' + nr.slice(-3), createdAt: (day || '2027-01-03') + 'T10:00:00Z', poNumber: nr, note: '', displayFinancialStatus: 'PAID', total, back: 0 }, o);
function noonApp(orders, props) {
  const a = app({ now: '2027-01-20T10:00:00Z', props: Object.assign({ NOON_DRY_RUN: 'false', GO_LIVE_DATE: '2027-01-01', QBO_NOON_CLEARING_ACCOUNT_ID: '225', QBO_COD_ACCOUNT_ID: '109', QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID: '72', QBO_NOON_FEES_ACCOUNT_ID: '171', QBO_NOON_ADS_ACCOUNT_ID: '168', QBO_BANK_ACCOUNT_ID: '31' }, props),
    shopify: q => { assert.match(q, /^query/); return { orders: { pageInfo: { hasNextPage: false }, nodes: a.orders.map(o => ({ ...o, totalPriceSet: { shopMoney: { amount: String(o.total) } }, totalRefundedSet: { shopMoney: { amount: String(o.back) } } })) } }; } });
  a.orders = orders; a.run("pqShopifyToken_ = () => 't'");
  a.bal = acc => Math.round(a.journals.concat(a.qbo.JournalEntry || []).flatMap(j => j.Line).reduce((s, l) => { const x = l.JournalEntryLineDetail; return s + (x.AccountRef.value === acc ? (x.PostingType === 'Debit' ? 1 : -1) * l.Amount : 0); }, 0) * 100) / 100;
  Object.defineProperty(a.qbo, 'Account', { get: () => [{ Id: '225', CurrentBalance: (a.open || 0) + a.bal('225') }] });
  a.preview = csv => plain(a.g.api_noonPreview('tok', csv));
  a.post = csv => a.g.api_noonPost('tok', csv, a.preview(csv).key);
  a.held = () => JSON.parse(a.props.NOON_HELD || '[]').map(h => h.o + ':' + h.w);
  return a;
}
test('Noon: one entry per payout gathers the orders, fees and ads of all its statements, and never revenue or the bank', () => {
  const a = noonApp([nord('NEGA0000000001', 1000), nord('NEGA0000000002', 500), nord('NEGA0000000003', 700)]);
  const csv = ncsv(nsale('2027-01-06', 'NEGA0000000001', 1000), nads('2027-01-06', 80, 30), nsale('2027-01-09', 'NEGA0000000002', 500), npay('2027-01-13', 1200.02), nsale('2027-01-13', 'NEGA0000000003', 700));
  const v = a.preview(csv); assert.equal(a.journals.length, 0); assert.equal(v.todo, 1); assert.equal(v.owed, 580); assert.equal(v.unpaid, 1200.02); assert.equal(v.diff, 0);
  assert.deepEqual(v.payouts[0].sum, { doc: 'NP-270113-120002', orders: 2, move: 1500, comm: -150, ship: -100, other: 0, ads: -50, diff: 0.02, net: 1200.02 }); assert.deepEqual(v.statements.map(s => s.status), ['wait', 'new', 'new']);
  const r = a.post(csv); assert.equal(r.status, 'ok', r.log); assert.match(ui()(`human(${JSON.stringify(r.summary)})`), /حوالات: 1/);
  assert.deepEqual(a.journals.map(j => [j.DocNumber, j.TxnDate]), [['NP-270113-120002', '2027-01-13']]);
  assert.deepEqual(plain(a.journals[0].Line.map(l => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount])),
    [['Debit', '225', 1200.02], ['Debit', '171', 150], ['Debit', '171', 100], ['Debit', '168', 50], ['Credit', '171', 0.02], ['Credit', '109', 1000], ['Credit', '109', 500]]);
  a.post(csv); assert.equal(a.journals.length, 1); assert.deepEqual(a.preview(csv).payouts.map(x => [x.post, x.status, x.covers]), [['posted', 'wait', 2]]);
  a.props.NOON_POSTED = '{}'; const again = a.preview(csv); assert.equal(again.todo, 0); assert.equal(again.payouts[0].post, 'found'); a.post(csv); assert.equal(a.journals.length, 1); assert.deepEqual(a.held(), []); assert.equal(Object.keys(JSON.parse(a.props.NOON_POSTED)).length, 3);   // ضاعت العلامات
});
test('Noon: overlapping files add only what is new, and a payout without its statements waits', () => {
  const a = noonApp([1, 2, 3].map(i => nord('NEGA000000000' + i, 1000))), s = (d, i) => nsale(d, 'NEGA000000000' + i, 1000);
  a.post(ncsv(s('2027-01-06', 1), s('2027-01-09', 2))); assert.equal(a.journals.length, 0);
  a.post(ncsv(s('2027-01-06', 1), npay('2027-01-07', 850), s('2027-01-09', 2))); assert.equal(a.journals.length, 1);
  const f = ncsv(s('2027-01-06', 1), npay('2027-01-07', 850), s('2027-01-09', 2), npay('2027-01-13', 850), s('2027-01-13', 3)), v = a.preview(f); assert.equal(v.todo, 1); assert.equal(v.owed, 850); assert.equal(v.unpaid, 1700); assert.equal(v.diff, 0);
  a.post(f); assert.equal(a.journals.length, 2); assert.equal(a.bal('225'), 1700);
  const p = a.preview(ncsv(npay('2027-01-20', 850))); assert.equal(p.todo, 0); assert.equal(p.payouts.find(x => x.date === '2027-01-20').post, 'stop'); assert.equal(p.problems.length, 1); assert.equal(p.unpaid, 1700);
  a.post(ncsv(s('2027-01-13', 3), npay('2027-01-20', 850))); assert.equal(a.journals.length, 3); assert.equal(a.bal('109'), -3000);
  const two = noonApp([nord('NEGA0000000001', 1000), nord('NEGA0000000002', 1000)]), g = ncsv(s('2027-01-06', 1), s('2027-01-09', 2), npay('2027-01-13', 850), npay('2027-01-13', 850)); two.post(g); assert.deepEqual(two.journals.map(j => j.DocNumber), ['NP-270113-85000', 'NP-270113-85000-2']); assert.equal(two.bal('225'), 1700);
  const skip = a.preview(ncsv(nsale('2027-01-16', 'NEGA0000000008', 300), nsale('2027-01-18', 'NEGA0000000009', 500), npay('2027-01-19', 400))); assert.ok(skip.problems.some(x => /لم تغطه/.test(x)));
});
test('Noon: missing, different, unpaid and repeated orders wait without stopping the payout, then post once when fixed', () => {
  const [A, B, C, D] = ['NEGA0000000011', 'NEGA0000000012', 'NEGA0000000013', 'NEGA0000000014'];
  const a = noonApp([nord(B, 634), nord(C, 300, '', { displayFinancialStatus: 'VOIDED' }), nord(D, 400), nord(D, 400)]);
  const csv = ncsv(nsale('2027-01-06', A, 100), nsale('2027-01-06', B, 850), nsale('2027-01-06', C, 300), nsale('2027-01-06', D, 400), npay('2027-01-07', 1285)), v = a.preview(csv);
  assert.deepEqual(v.held.map(h => h.w), ['missing', 'amount', 'unpaid', 'dupe']); assert.equal(v.heldSum, 1650); assert.equal(v.diff, 0);
  const r = a.post(csv); assert.equal(r.status, 'warn'); assert.match(ui()(`human(${JSON.stringify(r.summary)})`), /حوالات: 1.*تنتظر مراجعتكم: 4/);
  assert.equal(a.bal('109'), 0); assert.equal(a.bal('225'), -(165 + 200)); assert.equal(a.held().length, 4);
  a.post(csv); assert.equal(a.journals.length, 1); assert.equal(a.held().length, 4);
  a.orders = [nord(A, 100), nord(B, 850), nord(C, 300, '', { displayFinancialStatus: 'VOIDED' }), nord(D, 400)];
  assert.equal(a.preview('').late.length, 3); a.post(''); assert.deepEqual(a.held(), [C + ':unpaid']); assert.equal(a.bal('109'), -1350); assert.ok(a.journals.every(j => j.DocNumber.length <= 21));
  a.post(''); a.post(csv); assert.equal(a.journals.length, 4);
  const lost = noonApp([nord(B, 850)]), one = ncsv(nsale('2027-01-06', A, 100), nsale('2027-01-06', B, 850), npay('2027-01-07', 755)); lost.post(one); lost.props.NOON_POSTED = '{}'; lost.props.NOON_HELD = '[]'; lost.post(one); assert.equal(lost.journals.length, 1); assert.deepEqual(lost.held(), [A + ':missing']);
  const box = a.g.api_noonSettle('tok', JSON.parse(a.props.NOON_HELD)[0].id); assert.equal(box.held.length, 0); assert.equal(a.journals.length, 4); assert.throws(() => a.g.api_noonSettle('tok', 'x'));
});
test('Noon: an order split over two payouts waits, then both parts move together', () => {
  const O = 'NEGA0000000021', a = noonApp([nord(O, 900)]), one = [nsale('2027-01-06', O, 500), npay('2027-01-07', 400)].flat();
  a.post(ncsv(one)); assert.deepEqual(a.held(), [O + ':amount']);
  a.post(ncsv(one, nsale('2027-01-13', O, 400), npay('2027-01-14', 310))); assert.deepEqual(a.held(), []); assert.equal(a.bal('109'), -900); assert.equal(a.bal('225'), 710);
});
test('Noon: a return moves only against one Shopify refund of the same amount', () => {
  const O = 'NEGA0000000031', X = 'NEGA0000000032', a = noonApp([nord(O, 1000), nord(X, 2000)]), csv = ncsv(nsale('2027-01-06', O, 1000), npay('2027-01-07', 850), nret('2027-01-13', O, 1000, '2027-01-06'), nsale('2027-01-13', X, 2000), npay('2027-01-14', 835));
  a.post(csv); assert.deepEqual(a.held(), [O + ':norefund']); assert.equal(a.bal('109'), -3000);
  a.orders[0].back = 400; a.post(''); assert.deepEqual(a.held(), [O + ':refund']);
  a.orders[0].back = 1000; a.orders[0].displayFinancialStatus = 'REFUNDED'; a.post(''); assert.deepEqual(a.held(), []);
  assert.equal(a.bal('109'), -2000); assert.equal(a.bal('225'), 850 + 835);
  a.post(csv); assert.equal(a.journals.length, 3);
  const b = noonApp([nord(O, 1000, '', { back: 1000 }), nord(X, 2000)]); b.post(csv); assert.deepEqual(b.held(), []); assert.equal(b.journals.length, 2); assert.equal(b.bal('109'), -2000);
});
test('Noon: statements and orders from before go-live stay in the opening balance even when paid after it', () => {
  const [A, B, C, W] = ['NEGA0000000041', 'NEGA0000000042', 'NEGA0000000043', 'NEGA0000000044'], a = noonApp([nord(B, 1000, '2026-12-31'), nord(C, 200, '2027-01-02'), nord(W, 70, '2026-12-30')]);
  const csv = ncsv(nsale('2026-12-30', A, 1000, '2026-12-25'), nsale('2027-01-06', B, 1000, '2026-12-31'), nsale('2027-01-06', C, 200, '2026-12-31'), npay('2027-01-13', 1830));
  const v = a.preview(csv); assert.deepEqual(v.opening, { owed: 850, orders: 2, sales: 1070 }); assert.equal(v.openSales, 1000); assert.equal(v.held.length, 0); assert.equal(v.payouts[0].covers, 2);
  a.open = 1920; a.post(csv); assert.equal(a.journals.length, 1); assert.equal(a.bal('109'), -200);
  const w = a.preview(csv); assert.equal(w.bal, 1830 + 70); assert.equal(w.unpaid, 1830); assert.equal(w.diff, 70); assert.equal(w.opening.owed, 850);
  const first = noonApp([]), only = ncsv(nsale('2026-12-30', A, 1000, '2026-12-25'), npay('2027-01-05', 850)); first.open = 850; assert.equal(first.preview(ncsv(nsale('2026-12-30', A, 1000, '2026-12-25'))).diff, 0);
  assert.equal(first.preview(only).todo, 0); assert.equal(first.preview(only).diff, 0); first.post(only); assert.equal(first.journals.length, 0); assert.equal(first.preview(only).marks, 0); assert.equal(first.preview(only).unpaid, 850);
  const late = noonApp([nord(B, 1000, '2026-12-31', { back: 1000 }), nord(C, 2000)]); late.post(ncsv(nret('2027-01-13', B, 1000, '2026-12-31'), nsale('2027-01-13', C, 2000), npay('2027-01-14', 835))); assert.deepEqual(late.held(), [B + ':oldreturn']);
  const e = noonApp([], { GO_LIVE_DATE: '' }); assert.equal(e.post(csv).status, 'error'); assert.equal(e.journals.length, 0);
});
test('Noon: a payout is followed until it is recorded from the bank statement', () => {
  const O = 'NEGA0000000051', csv = ncsv(nsale('2027-01-06', O, 1000), npay('2027-01-13', 850));
  const dep = (acc, amt) => [{ Id: 'D9', TxnDate: '2027-01-14', TotalAmt: amt || 850, DepositToAccountRef: { value: '31' }, Line: [{ Amount: 850, DepositLineDetail: { AccountRef: { value: acc } } }] }];
  const on = f => { const a = noonApp([nord(O, 1000)]); f(a.qbo); const v = a.preview(csv); a.post(csv); assert.equal(a.journals.length, 1); assert.equal(a.journals[0].DocNumber, 'NP-270113-85000'); return [v.payouts[0].status, v.unpaid]; };
  assert.deepEqual(on(() => {}), ['wait', 850]); assert.deepEqual(on(q => { q.Deposit = dep('225'); }), ['found', 0]); assert.deepEqual(on(q => { q.Deposit = dep('225', 5000); }), ['found', 0]); assert.deepEqual(on(q => { q.Deposit = dep('99'); }), ['bank', 850]);
  assert.deepEqual(on(q => { q.Transfer = [{ Id: 'T1', TxnDate: '2027-01-13', Amount: 850, FromAccountRef: { value: '225' }, ToAccountRef: { value: '31' } }]; }), ['found', 0]);
  const l = (type, v) => ({ Amount: 850, JournalEntryLineDetail: { PostingType: type, AccountRef: { value: v } } });
  assert.deepEqual(on(q => { q.JournalEntry = [{ Id: 'J1', TxnDate: '2027-01-15', Line: [l('Debit', '31'), l('Credit', '225')] }]; }), ['found', 0]);
  const a = noonApp([nord(O, 1000)]); a.post(csv); assert.deepEqual(JSON.parse(a.props.NOON_POSTED)['P|2027-01-13|850.00|1'], ['-', 850, '2027-01-13', '100', 1]);
  const next = ncsv(nsale('2027-01-13', 'NEGA0000000052', 1000)); assert.equal(a.preview(next).unpaid, 850); assert.equal(a.preview(csv).marks, 0);
  a.qbo.Deposit = dep('225'); const v = a.preview(next); assert.equal(v.unpaid, 0); assert.equal(v.payouts[0].q, 'D9'); a.post(next); assert.equal(JSON.parse(a.props.NOON_POSTED)['P|2027-01-13|850.00|1'][0], 'D9'); assert.equal(a.preview(next).marks, 0); assert.equal(a.journals.length, 1);
});
test('Noon: dry run, a changed preview and a failure halfway never lose or repeat an entry', () => {
  const [A, B] = ['NEGA0000000061', 'NEGA0000000062'], csv = ncsv(nsale('2027-01-06', A, 1000), npay('2027-01-07', 850), nsale('2027-01-09', B, 500), npay('2027-01-13', 400));
  const d = noonApp([nord(A, 1000), nord(B, 500)], { NOON_DRY_RUN: '' }); assert.equal(d.preview(csv).dry, true); assert.match(d.post(csv).log, /DRY/); assert.equal(d.journals.length, 0); assert.equal(d.props.NOON_POSTED, undefined);
  const a = noonApp([nord(A, 1000), nord(B, 500)]), key = a.preview(csv).key; a.orders.pop(); assert.match(a.g.api_noonPost('tok', csv, key).error, /تغيّرت البيانات/); assert.equal(a.journals.length, 0);
  a.orders.push(nord(B, 500)); const old = a.g.UrlFetchApp.fetch; let n = 0;
  a.g.UrlFetchApp.fetch = (u, o) => { if (/\/journalentry\?/.test(u) && ++n === 2) { old(u, o); throw new Error('timeout'); } return old(u, o); };   // رُحّل وضاع الرد
  assert.match(a.post(csv).error, /توقف الترحيل بعد 1 من 2/); assert.equal(a.journals.length, 2);
  a.g.UrlFetchApp.fetch = old; a.post(csv); assert.equal(a.journals.length, 2); assert.equal(a.bal('225'), 1250); assert.deepEqual(a.held(), []);
});
test('Noon: a changed statement, an unknown amount or a wrong file is refused, not guessed', () => {
  const O = 'NEGA0000000071', a = noonApp([nord(O, 1000)]), P = npay('2027-01-07', 850), csv = ncsv(nsale('2027-01-06', O, 1000), P); a.post(csv);
  const v = a.preview(ncsv(nsale('2027-01-06', O, 1000), nads('2027-01-06', 9), P)); assert.equal(v.statements[0].status, 'changed'); assert.equal(v.todo, 0); assert.equal(v.problems.length, 1);
  const odd = a.preview(ncsv([nrow(nst('2027-01-13'), '', '', '2027-01-13', 'other', { pay: -5 })])); assert.equal(odd.statements[0].status, 'bad'); assert.equal(odd.todo, 0);
  assert.throws(() => a.preview('a,b\n1,2'), /ليس ملف معاملات نون/); assert.throws(() => a.preview(csv.replace('EGP', 'USD')), /USD/); assert.throws(() => a.preview(csv.replace(/900(?=\r)/, '901')), /لا يساوي الإجمالي/); assert.throws(() => a.preview(csv.replace(/,2027-01-06(?=,)/g, ',1/6/2027')), /إكسل/);
  assert.throws(() => a.g.api_noonPreview('bad', csv), /AUTH/); assert.equal(a.journals.length, 1);
});

/* ---------- تنظيم الواجهة ---------- */
test('every script has one place on the overview, products before stock and never beside it', () => {
  const h = fs.readFileSync(path.join(SRC, 'Index.html'), 'utf8'), a = app();
  const g = vm.createContext({}); vm.runInContext("let LANG='ar';" + h.slice(h.indexOf('const SHORT = {'), h.indexOf('const ICON = {')).replace(/const modeTag[\s\S]*$/, ''), g);
  const plan = vm.runInContext('PLAN', g), ids = plan.flatMap(x => x[1]);
  assert.deepEqual([...ids].sort(), Array.from(a.run('JOBS.map(j => j.id)')).sort());
  ids.forEach(id => assert.ok(vm.runInContext(`WHAT['${id}'] && WHAT['${id}'][1] && SHORT['${id}']`, g), id));
  assert.equal(ids[0], 'products'); assert.ok(plan.find(x => x[0] === 'rare')[1].includes('stock'));
  assert.equal(vm.runInContext("planned([{id:'po'},{id:'new'}]).map(x => x[0] + ':' + x[1].map(j => j.id)).join()", g), 'auto:po,rare:new');
});
test('the overview says from which date Bosta and Kashier post, and that Bosta also runs from its webhook', () => {
  const job = (props, id) => { const a = app({ props }); a.g.ScriptApp = { getProjectTriggers: () => [] }; a.props.APP_HEALTH_AUTO = a.props.APP_BACKUP_AUTO = '1'; return a.g.api_state('tok').jobs.find(j => j.id === id); };
  assert.equal(job({ BOSTA_PAYOUT_START_DATE: '2027-02-01', GO_LIVE_DATE: '2027-01-01' }, 'bosta').start, '2027-02-01');
  assert.equal(job({ KASHIER_PAYOUT_START_DATE: '2026-10-01', GO_LIVE_DATE: '2027-01-01' }, 'kashier').start, '2027-01-01');
  assert.equal(job({ GO_LIVE_DATE: '2027-01-01' }, 'kashier').start, ''); assert.equal(job({ KASHIER_PAYOUT_START_DATE: '2027-01-01', GO_LIVE_DATE: '' }, 'kashier').start, '');
  assert.equal(job({}, 'po').start, undefined); assert.equal(job({}, 'bosta').hook, false); assert.equal(job({ BOSTA_WEBHOOK_TOKEN: 'x' }, 'bosta').hook, true); assert.equal(job({ BOSTA_WEBHOOK_TOKEN: 'x' }, 'po').hook, false);
});
test('a result never shows raw JSON, and a dry run lists its entries', () => {
  const run = ui();
  assert.doesNotMatch(run(`human('{"something":{"new":1}}')`), /\{/); assert.doesNotMatch(run(`human('{"processed":["gid://shopify/1","gid')`), /\{/);
  const h = fs.readFileSync(path.join(SRC, 'Index.html'), 'utf8'), g = vm.createContext({});
  vm.runInContext(h.slice(h.indexOf('function cleanLog('), h.indexOf('const API_URL')) + h.slice(h.indexOf('function fullOf('), h.indexOf('const skipText')), g);
  const je = n => ({ DocNumber: 'D' + n, TxnDate: '2027-01-02', Line: [{ Amount: 10.5, Description: 'a } "b" {', JournalEntryLineDetail: { PostingType: 'Debit' } }, { Amount: 10.5, JournalEntryLineDetail: { PostingType: 'Credit' } }] });
  g.log = 'Sat Jan 02 INFO: DRY 2027-01:e1 ' + JSON.stringify(je(1)) + '\nSat Jan 02 INFO: ' + JSON.stringify(je(2), null, 2) + '\nSat Jan 02 INFO: {"ok":true}\n{"cut';
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('entriesIn(log)', g))), [1, 2].map(n => ({ no: 'D' + n, d: '2027-01-02', sum: 10.5 })));
  g.r = { summary: '{"cut', log: 'RESULT: {"ok":true}\n\nx' }; assert.equal(vm.runInContext('fullOf(r)', g), '{"ok":true}');
  g.r = { summary: 'boom', error: 'boom', log: '', result: '' }; assert.equal(vm.runInContext('fullOf(r)', g), 'boom');
});
