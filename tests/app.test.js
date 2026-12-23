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
  }, opts.props), cache: { QBO_ACCESS_TOKEN: 'q', APP_S_tok: '1' }, journals: [], urls: [], shopify: opts.shopify };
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
      if (/query\?/.test(u)) { const m = decodeURIComponent(u).match(/DocNumber = '([^']*)'/); const f = w.journals.filter(j => m && j.DocNumber === m[1]);
        return res({ QueryResponse: f.length ? { JournalEntry: f } : {} }); }
      const j = Object.assign(JSON.parse(o.payload), { Id: String(100 + w.journals.length) }); w.journals.push(j); return res({ JournalEntry: j });   // من غير TotalAmt عن قصد
    } }
  };
  const RealDate = Date;
  g.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(w.now); } static now() { return w.now.getTime(); } };
  vm.createContext(g);
  ['Alex', 'Bosta', 'Core', 'GoogleAds', 'Kashier', 'MetaAds', 'PO', 'Payroll', 'Products'].forEach(f => vm.runInContext(fs.readFileSync(path.join(SRC, f + '.gs'), 'utf8'), g, { filename: f + '.gs' }));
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
    pick('function human(s){', '// اسم الزرار بدل') + pick('const fmt = ', 'async function loadPayroll') +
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
  app().run('JOBS').forEach(j => {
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
  const a = app({ props: Object.assign({ PROCESSED: '[]' }, props) }), posts = [];
  a.run(`getShopifyToken_ = () => 't'; getSuppliersByTransfer_ = () => ({ T: 'Sup' }); getReceivedTransfers_ = () => [{ id: 'T', name: '#T1' }];
    getOlderReceivedTransfers_ = () => []; getTransferItems_ = () => [{ title: 'P', sku: 'S', qty: 2, cost: 5 }];
    qboQuery_ = (p, t, q) => /from Vendor/.test(q) ? { Vendor: [{ Id: '1' }] } : /from Item/.test(q) ? { Item: [{ Id: '7' }] } : {};`);
  const cells = []; a.g.SpreadsheetApp = { flush() {}, openById: () => ({ getSheetByName: () => ({ clearContents() {}, getRange: () => ({ setValues: v => cells.push(v) }) }) }) };
  a.g.UrlFetchApp.fetch = (u, o) => { posts.push(u); return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ Bill: { TxnDate: '2027-01-10', TotalAmt: 10 } }) }; };
  return Object.assign(a, { posts, cells });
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
