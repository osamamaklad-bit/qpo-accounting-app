// بيشغّل ملفات src/ في Node بخدمات Apps Script وهمية. مفيش أي اتصال حقيقي.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const SRC = path.join(__dirname, '..', 'src');

function app(opts) {
  opts = opts || {};
  const w = { now: new Date(opts.now || '2027-01-10T10:00:00Z'), props: Object.assign({
    QBO_REALM_ID: '1', SHOP: 's.myshopify.com', PAYROLL_DRY_RUN: 'false', APP_PASSWORD: 'correct horse battery',
    QBO_RENT_EXPENSE_ACCOUNT_ID: '1', QBO_SALARY_EXPENSE_ACCOUNT_ID: '2', QBO_CASH_ACCOUNT_ID: '3', QBO_BANK_ACCOUNT_ID: '4', QBO_ADVANCES_ACCOUNT_ID: '5',
    PAYROLL_ITEMS: JSON.stringify([{ id: 'e1', type: 'salary', name: 'X', amount: 5000, payFrom: 'cash', recurrence: 'monthly', day: 1, advanceBalance: 0, deduction: { kind: 'none' } }])
  }, opts.props), cache: { QBO_ACCESS_TOKEN: 'q', APP_S_tok: '1' }, journals: [], payments: [], qbo: {}, urls: [], shopify: opts.shopify };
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
      if (/query\?/.test(u) && !/DocNumber/.test(u)) { const q = decodeURIComponent(u), e = q.match(/from (\w+)/)[1], id = q.match(/ Id = '(\w+)'/), v = q.match(/VendorRef = '(\w+)'/);
        return res({ QueryResponse: { [e]: (w.qbo[e] || []).filter(x => (!id || x.Id === id[1]) && (!v || x.VendorRef.value === v[1])) } }); }
      if (/from BillPayment/.test(decodeURIComponent(u))) return res({ QueryResponse: { BillPayment: w.payments.filter(b => decodeURIComponent(u).includes(b.DocNumber)) } });
      if (/query\?/.test(u)) { const m = decodeURIComponent(u).match(/DocNumber = '([^']*)'/); const f = w.journals.filter(j => m && j.DocNumber === m[1]);
        return res({ QueryResponse: f.length ? { JournalEntry: f } : {} }); }
      if (/billpayment\?/.test(u)) { const b = Object.assign(JSON.parse(o.payload), { Id: String(500 + w.payments.length) }); w.payments.push(b); return res({ BillPayment: b }); }
      const j = Object.assign(JSON.parse(o.payload), { Id: String(100 + w.journals.length) }); w.journals.push(j); return res({ JournalEntry: j });   // من غير TotalAmt عن قصد
    } }
  };
  const RealDate = Date;
  g.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(w.now); } static now() { return w.now.getTime(); } };
  vm.createContext(g);
  ['Alex', 'Backup', 'Bosta', 'Cash', 'Core', 'GoogleAds', 'Kashier', 'MetaAds', 'PO', 'Payroll', 'Products', 'Suppliers'].forEach(f => vm.runInContext(fs.readFileSync(path.join(SRC, f + '.gs'), 'utf8'), g, { filename: f + '.gs' }));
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
  const ids = g => Array.from(app({ shopify, props: g ? { GO_LIVE_DATE: g } : {} }).run(`getOlderReceivedTransfers_(${P}, 't')`), t => t.id);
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
  a.run('JOBS.concat(GROUPS)').forEach(j => (j.props || []).filter(k => k !== j.dryKey).forEach(k => {
    assert.ok(named[k] && named[k][0] && named[k][1], k); assert.notEqual(run(`keyLabel('${k}')`), k);
  }));
  assert.match(p_(run, 'Missing script property: ALEX_SHEET_ID'), /شيت مندوب إسكندرية/);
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
  assert.equal(run("dayName('2027-01-02')"), 'النهارده'); assert.equal(run("dayName('2027-01-01 23:59:00')"), 'امبارح');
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
  app().run('JOBS').filter(j => j.id !== 'backup').forEach(j => {   // النسخة الاحتياطية مش بتكتب في QBO
    assert.ok(j.props.includes(j.dryKey), j.id); assert.equal(j.actions.filter(x => x.dry).length, 1, j.id);
  });
});
const sheet = rows => ({ openById: () => ({ getSpreadsheetTimeZone: () => 'Africa/Cairo', getSheetByName: () => ({ getDataRange: () => ({ getDisplayValues: () => rows, getValues: () => rows }) }) }) });
const GADS = [['Date', 'Type', 'Description', 'Costs', 'Credits', 'Running balance'], ['2027-01-05', 'Campaign', '', '100', '', ''], ['2027-01-06', 'Campaign', '', '50.5', '', '']];
test('Google Ads: dry run posts and marks nothing, live posts once', () => {
  const a = app({ props: { QBO_GADS_EXPENSE_ACCOUNT_ID: '8', QBO_GADS_CLEARING_ACCOUNT_ID: '9', GADS_DRY_RUN: 'true' } });
  a.g.SpreadsheetApp = sheet(GADS);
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
const BOSTA = { QBO_BOSTA_CLEARING_ACCOUNT_ID: 'C', QBO_BOSTA_FEES_ACCOUNT_ID: 'F', QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID: 'U', BOSTA_DRY_RUN: 'false', BOSTA_PAYOUT_START_DATE: '2027-01-01' };
const bostaJe = (amount, extras) => { const a = app({ props: BOSTA });
  a.g.x = [{ transaction_id: 'P1', transaction_date: '2027-01-05T10', amount }, extras, [{ tracking_number: 'T', cash_collected: 500, bosta_fees: 50 }]];
  return a.run('buildBostaPayoutJournal_(x[0], x[1], x[2])').Line.map(l => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount]); };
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
  assert.equal(r.status, 'warn'); assert.match(ui()(`human(${JSON.stringify(r.summary)})`), /اتعدّل في ميتا/);
  assert.equal(a.g.metaSpendPost().changed[0].booked, 70); assert.equal(a.journals.length, 1);
  a.journals[0].Line.forEach(l => { l.Amount = 90; });
  assert.equal(a.g.metaSpendPost().changed, undefined); assert.equal(JSON.parse(a.props.META_DAY_AMOUNTS)['2027-01-05'], 90);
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
  assert.match(ui()(`problem('gads', ${JSON.stringify(L)}).text`), /متشتغلش/);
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
  const a = app({ props: { CASH_SETUP: JSON.stringify({ cats: [{ id: 'c1', name: 'نقل', acc: '99' }], partners: [] }) } });
  a.qbo.Account = [ACC('1', 'Rent', 'Expense'), ACC('2', 'Sales', 'Income'), ACC('3', 'Cash', 'Bank'), ACC('4', 'Bank', 'Bank')];
  const by = {}; a.g.api_accountsCheck('tok').forEach(x => { by[x.key || x.label] = x; });
  assert.equal(by.QBO_RENT_EXPENSE_ACCOUNT_ID.status, 'ok'); assert.equal(by.QBO_SALARY_EXPENSE_ACCOUNT_ID.status, 'type'); assert.equal(by.QBO_SALARY_EXPENSE_ACCOUNT_ID.name, 'Sales');
  assert.equal(by.QBO_ADVANCES_ACCOUNT_ID.status, 'missing'); assert.equal(by['نقل'].status, 'missing'); assert.equal(by.QBO_PENALTIES_ACCOUNT_ID.status, 'empty');
  assert.ok(by.KASHIER_FEES_ACC_ID && !by.META_AD_ACCOUNT_ID);
});

/* ---------- الخزنة ---------- */
const CASHP = { CASH_DRY_RUN: 'false', QBO_CASH_DIFF_ACCOUNT_ID: '9', CASH_SETUP: JSON.stringify({ cats: [{ id: 'c1', name: 'تغليف', acc: '20' }, { id: 'c2', name: 'نقل', acc: '' }], partners: [{ id: 'p1', name: 'شريك', acc: '30' }] }) };
const cashApp = (props, now) => { const a = app({ now, props: Object.assign({}, CASHP, props) }); a.qbo.Account = [ACC('3', 'Cash', 'Bank', 1000)]; return a; };
const sides = j => j.Line.map(l => [l.JournalEntryLineDetail.PostingType[0], l.JournalEntryLineDetail.AccountRef.value, l.Amount].join(' ')).join(' | ');
const plain = x => JSON.parse(JSON.stringify(x));
test('cash box: expenses and partner movements hit the right accounts', () => {
  const a = cashApp(), go = m => a.g.api_cashMove('tok', Object.assign({ amount: 50.255 }, m));
  assert.equal(go({ k: 'exp', id: 'c1', from: 'bank', req: REQ, note: 'أكياس' }).recorded, true);   // المصروف من الصندوق دايمًا
  go({ k: 'out', id: 'p1', from: 'cash', req: REQ2 }); const s = go({ k: 'in', id: 'p1', from: 'bank', req: 'c'.repeat(16), day: '2027-01-09' }).state;
  assert.deepEqual(a.journals.map(sides), ['D 20 50.26 | C 3 50.26', 'D 30 50.26 | C 3 50.26', 'D 4 50.26 | C 30 50.26']);
  assert.equal(a.journals[2].TxnDate, '2027-01-09'); assert.ok(a.journals.every(j => j.DocNumber.length <= 21));
  assert.deepEqual(plain(s.log.map(x => x.k)), ['in', 'out', 'exp']); assert.equal(s.balance, 1000);
});
test('cash box: repeating a request posts once, even if the screen log was lost', () => {
  const a = cashApp(), m = { k: 'exp', id: 'c1', amount: 50, req: REQ };
  a.g.api_cashMove('tok', m); assert.equal(a.g.api_cashMove('tok', m).recorded, true); delete a.props.CASH_LOG;
  const r = a.g.api_cashMove('tok', m); assert.equal(r.qboId, '100'); assert.equal(a.journals.length, 1); assert.equal(r.state.log.length, 1);
});
test('cash box: dry by default, and refuses bad dates, amounts and missing accounts', () => {
  const m = o => Object.assign({ k: 'exp', id: 'c1', amount: 50, req: REQ }, o), a = cashApp();
  [{ amount: 0 }, { amount: 'x' }, { id: 'c2' }, { id: 'zz' }, { req: 'x' }, { day: '2027-01-11' }, { day: '2026-10-01' }, { day: '2027-13-40' }].forEach(o => assert.throws(() => a.g.api_cashMove('tok', m(o)), JSON.stringify(o)));
  assert.throws(() => a.g.api_cashMove('bad', m()), /AUTH/);
  const b = cashApp({ GO_LIVE_DATE: '2027-01-05' }); assert.throws(() => b.g.api_cashMove('tok', m({ day: '2027-01-04' })), /2027-01-05/);
  const c = cashApp({ CASH_DRY_RUN: '', GO_LIVE_DATE: '2027-02-01' }), r = c.g.api_cashMove('tok', m());
  assert.equal(r.recorded, true); assert.equal(r.qboId, ''); assert.equal(a.journals.length + b.journals.length + c.journals.length, 0); assert.equal(c.props.CASH_LOG, undefined);
});
test('cash count: the difference is computed, posted once, and only while the balance is unchanged', () => {
  const a = cashApp(); let s = a.g.api_cashCount('tok', 940, REQ); a.g.api_cashCount('tok', 940, REQ);
  assert.equal(JSON.parse(a.props.CASH_COUNTS).length, 1); assert.equal(s.counts[0].x, -60); assert.equal(a.journals.length, 0);
  a.qbo.Account[0].CurrentBalance = 900; let r = a.g.api_cashAdjust('tok', REQ); assert.equal(r.recorded, false); assert.match(r.error, /عدّها تاني/);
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
const supApp = props => { const a = app({ props: Object.assign({ SUPPLIERS_DRY_RUN: 'false' }, props) });
  a.qbo.Vendor = [{ Id: '1', DisplayName: 'أ', Balance: 350 }, { Id: '2', DisplayName: 'ب', Balance: 500 }, { Id: '3', DisplayName: 'صفر', Balance: 0 }];
  a.qbo.Bill = [bill('12', '1', '2027-01-05', 200, 200), bill('11', '1', '2027-01-02', 300, 100), bill('13', '2', '2027-01-03', 400, 400)]; return a; };
test('suppliers: lists open balances and pays the oldest bills first', () => {
  const a = supApp(), l = a.g.api_suppliers('tok').list;
  assert.deepEqual(plain(l.map(v => [v.id, v.bal, v.open, v.bills.map(b => b.id).join()])), [['2', 500, 400, '13'], ['1', 350, 300, '11,12']]);
  const p = { vendor: '1', name: 'أ', amount: 150, from: 'bank', open: 300, req: REQ }, r = a.g.api_supplierPay('tok', p);
  assert.equal(r.qboId, '500'); const b = a.payments[0];
  assert.deepEqual([b.PayType, b.CheckPayment.BankAccountRef.value, b.VendorRef.value, b.TotalAmt], ['Check', '4', '1', 150]);
  assert.deepEqual(b.Line.map(x => [x.Amount, x.LinkedTxn[0].TxnId, x.LinkedTxn[0].TxnType]), [[100, '11', 'Bill'], [50, '12', 'Bill']]);
  a.qbo.Bill = [bill('12', '1', '2027-01-05', 200, 150)]; a.g.api_supplierPay('tok', p); delete a.props.SUPPLIERS_LOG; assert.equal(a.g.api_supplierPay('tok', p).qboId, '500');
  assert.equal(a.payments.length, 1);
});
test('suppliers: refuses overpaying, stale screens and pays nothing in dry run', () => {
  const p = o => Object.assign({ vendor: '1', name: 'أ', amount: 100, from: 'cash', open: 300, req: REQ }, o), a = supApp();
  assert.match(a.g.api_supplierPay('tok', p({ amount: 301 })).error, /300/); assert.match(a.g.api_supplierPay('tok', p({ open: 250 })).error, /اتغيرت/);
  assert.equal(a.g.api_supplierPay('tok', p({ open: undefined })).recorded, false); assert.throws(() => a.g.api_supplierPay('tok', p({ vendor: "1' or" })));
  const d = supApp({ SUPPLIERS_DRY_RUN: '' }), r = d.g.api_supplierPay('tok', p()); assert.equal(r.recorded, true); assert.equal(r.qboId, '');
  assert.equal(a.payments.length + d.payments.length, 0);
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
