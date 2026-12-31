/**
 * STOCK TO QBO — مزامنة كميات المخزون فقط، في اتجاه واحد: شوبيفاي ← QuickBooks. يدويًا من الزر.
 *
 * الكمية = on_hand مجموعة من كل المواقع في شوبيفاي. لا يكتب شيئًا في شوبيفاي، ولا يغيّر اسمًا أو سعرًا أو تكلفة في QBO.
 * الترحيل بالفرق بين شوبيفاي و QtyOnHand، فالضغط مرة أخرى لا يجد فرقًا ولا يكرر شيئًا.
 *
 * الزيادة = Bill مجموعه صفر باسم المورد STOCK.VENDOR: سطر لكل منتج بتكلفته، وسطر سالب على الحساب المقابل.
 *   السبب: InventoryAdjustment يقبل الكمية فقط، و QBO يسعّرها بنفسه بتكلفته الأولى لا بـ PurchaseCost الحالي (حدث يوم 2026-12-31).
 * النقص = InventoryAdjustment، لأن قيمته من تكلفة البضاعة المسجلة في QBO.
 *
 *   أول مزامنة (مخزون أول المدة): الزيادة مقابل QBO_STOCK_OPENING_ACCOUNT_ID بتاريخ GO_LIVE_DATE
 *   ما بعدها، وكل نقص:             مقابل QBO_STOCK_ADJUST_ACCOUNT_ID بتاريخ اليوم
 *
 * STOCK_OPENING (بيانات حالة) = {date, wait}: متى اكتمل مخزون أول المدة، وأرقام منتجات لم تدخله لأنها بلا تكلفة.
 * هذه المنتجات تدخل بحساب أول المدة عندما تُضاف تكلفتها.
 */
const STOCK = { LINES: 40, FIRST: 5, READS: 4, WAIT_MS: 5000, VENDOR: 'Shopify Stock', LEVELS: 10, SHEET: 'Stock Sync', LOG_ROWS: 150 };

function stockDry() { return withDry_(stockSync); }

function stockSync() {
  const dry = dryRun_('STOCK_DRY_RUN');
  if (dry) return stockRun_(true);
  if (!goLive_()) throw new Error('Missing script property: GO_LIVE_DATE');
  if (beforeGoLive_(todayCairo_())) throw new Error('لم يُرحَّل شيء: مزامنة المخزون تبدأ من تاريخ البدء ' + goLive_() + '.');

  // أوامر الشراء والمنتجات تغيّر الكمية أو التكلفة، فلا يعمل أيٌّ منهما أثناء الترحيل
  const held = [];
  try {
    ['po', 'products'].forEach(function (id) {
      if (!acquireJob_(id)) throw new Error('لم يُرحَّل شيء: ' + findJob_(id).name + ' تعمل الآن. انتظر حتى تنتهي ثم أعد المحاولة.');
      held.push(id);
    });
    return stockRun_(false);
  } finally {
    held.forEach(releaseJob_);
  }
}

function stockRun_(dry) {
  const started = Date.now(), P = PropertiesService.getScriptProperties();
  const state = JSON.parse(P.getProperty('STOCK_OPENING') || 'null');
  const transfers = stockTransfers_();
  const plan = stockPlan_(stockShopify_(), pqLoadQboItems_(), state);
  const changes = plan.rows.filter(function (r) { return r.diff; });
  const sum = function (f) { return payR2_(changes.reduce(function (s, r) { return s + f(r); }, 0)); };

  const out = { stock: plan.stocked, up: changes.filter(function (r) { return r.diff > 0; }).length,
    down: changes.filter(function (r) { return r.diff < 0; }).length, value: sum(function (r) { return r.diff * r.cost; }),
    skip: plan.skipped, left: 0, dryRun: dry };
  if (!state) out.opening = true;
  if (dry && changes.some(function (r) { return r.open; })) out.openDoc = goLive_();   // تاريخ مستند أول المدة، ليظهر في سؤال التأكيد
  if (transfers.partial.length) out.partial = transfers.partial.length;

  plan.rows.slice(0, STOCK.LOG_ROWS).forEach(function (r) {
    out_('', r.name + ' [' + r.sku + ']: ' + (r.diff ? r.qbo + ' ← ' + r.shop + ' (' + (r.diff > 0 ? '+' : '') + r.diff + ')' : '') + (r.note ? ' ' + r.note : ''));
  });
  if (plan.rows.length > STOCK.LOG_ROWS) out_('NOTE', 'القائمة أطول من ذلك. الباقي في ورقة "' + STOCK.SHEET + '".');
  if (transfers.partial.length) out_('NOTE', 'تحويلات استُلم جزء منها ولا Bill لها بعد: ' + transfers.partial.join(', ') + '. كميتها داخلة في شوبيفاي، وسيضيفها الـ Bill مرة أخرى عند اكتمال الاستلام، ثم تصححها المزامنة التالية.');
  try { stockSheet_(plan.rows); } catch (e) { out_('NOTE', 'لم تُكتب ورقة "' + STOCK.SHEET + '": ' + e); }

  const unbilled = transfers.unbilled.length
    ? 'بضاعة مستلمة لم يُنشأ لها Bill بعد (' + transfers.unbilled.join(', ') + '). شغّل أوامر الشراء أولًا حتى لا تُحسب مرتين.' : '';
  const needs = function (open) { return changes.some(function (r) { return r.open === open; }); };
  if (dry) {
    if (unbilled) out_('WARN', 'WARN: ' + unbilled);
    out.why = beforeGoLive_(todayCairo_()) ? 'early' : unbilled ? 'po'
      : (needs(true) && !P.getProperty('QBO_STOCK_OPENING_ACCOUNT_ID')) || (needs(false) && !P.getProperty('QBO_STOCK_ADJUST_ACCOUNT_ID')) ? 'acc' : undefined;
    return out;
  }

  if (unbilled) throw new Error('لم يُرحَّل شيء: ' + unbilled);
  const docs = [];
  // الزيادات أولًا: قيمتها معروفة ويمكن التحقق منها، أما قيمة النقص فيحددها QBO
  [[true, true], [false, true], [false, false]].forEach(function (g) {
    const open = g[0], up = g[1], rows = changes.filter(function (r) { return r.open === open && r.diff > 0 === up; });
    if (!rows.length) return;
    const account = req_(open ? 'QBO_STOCK_OPENING_ACCOUNT_ID' : 'QBO_STOCK_ADJUST_ACCOUNT_ID');
    // أول مستند زيادة صغير: إن سجّل QBO قيمة أخرى يكون الخطأ في منتجات قليلة
    while (rows.length) docs.push({ open: open, up: up, account: account, rows: rows.splice(0, up && !docs.length ? STOCK.FIRST : STOCK.LINES) });
  });

  const ups = docs.some(function (d) { return d.up; });
  const asset = ups ? req_('QBO_ASSET_ACCOUNT_ID') : P.getProperty('QBO_ASSET_ACCOUNT_ID'), vendor = ups ? stockVendor_() : '', stamp = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyyMMdd-HHmm');
  const before = docs.length && asset ? stockAsset_(asset) : 0;
  let sent = 0, expected = 0, off = false;
  while (sent < docs.length && !off && Date.now() - started < PQ.MAX_RUN_MS) {
    const d = docs[sent];
    try {
      stockPost_(d, 'STK-' + stamp + '-' + (sent + 1), vendor);
    } catch (e) {
      throw new Error('توقف الترحيل بعد ' + sent + ' من ' + docs.length + ' مستندات. ما رُحّل محفوظ، والضغط مرة أخرى يكمل الباقي دون تكرار. السبب: ' + ((e && e.message) || e));
    }
    sent++;
    expected += d.rows.reduce(function (s, r) { return s + stockAmount_(r); }, 0);
    // بعد كل مستند زيادة: هل سجّل QBO القيمة المتوقعة؟ إن لم يفعل نتوقف قبل الباقي
    // قد يتأخر التقرير لحظات عن المستند، فنعيد القراءة قبل الحكم
    for (let n = 1; d.up; n++) {
      off = Math.abs(stockAsset_(asset) - before - expected) > 1;
      if (!off || n >= STOCK.READS) break;
      Utilities.sleep(STOCK.WAIT_MS);
    }
  }
  if (sent && asset) {
    const real = payR2_(stockAsset_(asset) - before);
    out_('NOTE', 'تغيّر رصيد حساب المخزون: ' + real + '، والمتوقع من التكلفة: ' + payR2_(expected));
    if (off) out_('WARN', 'WARN: القيمة المسجلة في QuickBooks لا تطابق المتوقع، فتوقف الترحيل بعد المستند رقم ' + sent + '. راجعه قبل الضغط مرة أخرى.');
  }
  for (let i = sent; i < docs.length; i++) out.left += docs[i].rows.length;
  if (off) out.off = true;
  if (!out.left && !off) P.setProperty('STOCK_OPENING', JSON.stringify({ date: state ? state.date : todayCairo_(), wait: plan.wait }));
  return out;
}

/* كل متغيرات شوبيفاي مع مجموع on_hand من كل المواقع */
function stockShopify_() {
  const all = [];
  let after = null, more = true;
  while (more) {
    const c = pqShopify_(`query StockVariants($after: String) {
      productVariants(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { sku title requiresComponents product { title }
          inventoryItem { tracked inventoryLevels(first: ${STOCK.LEVELS}) { pageInfo { hasNextPage } nodes { quantities(names: ["on_hand"]) { quantity } } } } }
      }
    }`, { after: after }).data.productVariants;
    c.nodes.forEach(function (v) {
      const lv = v.inventoryItem.inventoryLevels;
      if (lv.pageInfo.hasNextPage) throw new Error('عدد مواقع شوبيفاي أكبر من ' + STOCK.LEVELS + '، فالمجموع سيكون ناقصًا. لم يُرحَّل شيء.');
      // موقع لم ترد كميته لا يُحسب صفرًا: كمية المنتج كله تصبح null فيظهر في القائمة ولا يُزامَن
      const known = lv.nodes.every(function (l) { return l.quantities.length && l.quantities[0].quantity !== null; });
      all.push({ sku: pqText_(v.sku), name: pqBuildName_(v), tracked: v.inventoryItem.tracked, bundle: v.requiresComponents,
        qty: known ? lv.nodes.reduce(function (s, l) { return s + l.quantities[0].quantity; }, 0) : null });
    });
    more = c.pageInfo.hasNextPage;
    after = c.pageInfo.endCursor;
    if (more) Utilities.sleep(700);
  }
  if (!all.length) throw new Error('لم تصل أي منتجات من شوبيفاي. لم يُرحَّل شيء.');
  return all;
}

/* الفروق المطلوبة + ما لا يمكن مزامنته وسببه. لا يكتب شيئًا */
function stockPlan_(variants, qbo, state) {
  const rows = [], bySku = {}, bundles = {}, wait = [], waiting = (state && state.wait) || [];
  const NO_QTY = 'لم يرسل شوبيفاي كميته في أحد المواقع';
  let skipped = 0, stocked = 0;
  const skip = function (v, note, item) {
    skipped++;
    rows.push({ name: v.name, sku: v.sku, shop: v.qty, qbo: item ? Number(item.QtyOnHand) || 0 : '', diff: 0, cost: 0, note: 'لم يُزامَن: ' + note });
  };

  variants.forEach(function (v) {
    const k = v.sku.toLowerCase();
    // العرض المجمّع ليس له مخزون خاص به، وشوبيفاي لا يرسل له on_hand: مخزونه هو مخزون المنتجات التي يتكون منها
    if (v.bundle) { bundles[k] = true; return; }
    if (v.qty > 0) stocked++;
    if (!v.sku || v.sku === '0') { if (v.qty > 0) skip(v, 'بلا رمز SKU'); else if (v.qty === null) skip(v, NO_QTY); return; }
    (bySku[k] = bySku[k] || []).push(v);
  });

  Object.keys(bySku).forEach(function (k) {
    const same = bySku[k], full = same.filter(function (v) { return v.qty > 0; }), v = full[0] || same[0], item = qbo.bySku[k];
    const has = item ? Number(item.QtyOnHand) || 0 : 0;
    if (same.some(function (x) { return x.qty === null; })) return same.forEach(function (x) { skip(x, x.qty === null ? NO_QTY : 'رمز SKU مشترك مع منتج لم ترد كميته', item); });
    if (full.length > 1) return full.forEach(function (x) { skip(x, 'رمز SKU مكرر في أكثر من منتج له مخزون', item); });
    if (!v.tracked) { if (v.qty > 0 || has) skip(v, 'شوبيفاي لا يتتبع كميته', item); return; }
    if (!item) { if (v.qty > 0) skip(v, 'غير موجود في QuickBooks. زامن المنتجات أولًا'); return; }
    if (item.Active === false || item.Type !== 'Inventory') { if (v.qty > 0 || has) skip(v, item.Active === false ? 'غير مفعّل في QuickBooks' : 'ليس من نوع Inventory في QuickBooks', item); return; }

    const target = Math.max(v.qty, 0), diff = Math.round((target - has) * 1e5) / 1e5, cost = Number(item.PurchaseCost) || 0;
    const late = waiting.indexOf(String(item.Id)) > -1;
    if (diff > 0 && !cost) {
      if (!state || late) wait.push(String(item.Id));
      return skip(v, 'بلا تكلفة في QuickBooks. أضف التكلفة في شوبيفاي ثم زامن المنتجات', item);
    }
    const note = v.qty < 0 ? 'الكمية في شوبيفاي سالبة (' + v.qty + ')، فحُسبت صفرًا' : '';
    if (diff || note) rows.push({ id: item.Id, name: v.name, sku: v.sku, shop: target, qbo: has, diff: diff, cost: cost, note: note, open: diff > 0 && (!state || late) });
  });

  Object.keys(qbo.bySku).forEach(function (k) {
    const i = qbo.bySku[k];
    if (!bySku[k] && i.Type === 'Inventory' && Number(i.QtyOnHand)) skip({ name: i.Name, sku: i.Sku, qty: '' }, bundles[k] ? 'عرض مجمّع له كمية في QuickBooks، ومخزونه محسوب في منتجاته' : 'له كمية في QuickBooks وغير موجود في شوبيفاي', i);
  });
  return { rows: rows, stocked: stocked, skipped: skipped, wait: wait };
}

/* بضاعة دخلت مخزون شوبيفاي ولم يدخل الـ Bill الخاص بها QBO بعد */
function stockTransfers_() {
  const props = PropertiesService.getScriptProperties(), token = getShopifyToken_(props);
  const billed = JSON.parse(props.getProperty('PROCESSED') || '[]');
  const suppliers = getSuppliersByTransfer_(props, token);
  const open = function (t) { return suppliers[t.id] && billed.indexOf(t.id) < 0; }, name = function (t) { return t.name; };
  const partial = shopifyGql_(props, token, `{ inventoryTransfers(first: 25, reverse: true) {
    nodes { id name status shipments(first: 10) { nodes { dateReceived } } } } }`).inventoryTransfers.nodes;
  return {
    unbilled: getReceivedTransfers_(props, token).concat(getOlderReceivedTransfers_(props, token)).filter(open).map(name),
    partial: partial.filter(function (t) {
      return t.status !== 'TRANSFERRED' && open(t) && t.shipments.nodes.some(function (s) { return s.dateReceived; });
    }).map(name)
  };
}

function stockAmount_(r) { return payR2_(r.diff * r.cost); }

function stockPost_(doc, number, vendor) {
  if (FORCE_DRY) throw new Error('Dry run: posting is blocked');
  const body = {
    TxnDate: doc.open ? goLive_() : todayCairo_(),
    DocNumber: number,
    PrivateNote: doc.open ? 'مخزون أول المدة من شوبيفاي' : 'فروق المخزون مع شوبيفاي'
  };
  if (doc.up) {
    const total = payR2_(doc.rows.reduce(function (s, r) { return s + stockAmount_(r); }, 0));
    body.VendorRef = { value: vendor };
    body.Line = doc.rows.map(function (r) {
      return { DetailType: 'ItemBasedExpenseLineDetail', Amount: stockAmount_(r),
        ItemBasedExpenseLineDetail: { ItemRef: { value: String(r.id) }, Qty: r.diff, UnitPrice: r.cost } };
    }).concat({ DetailType: 'AccountBasedExpenseLineDetail', Amount: -total, Description: body.PrivateNote,
      AccountBasedExpenseLineDetail: { AccountRef: { value: doc.account } } });
  } else {
    body.AdjustAccountRef = { value: doc.account };
    body.Line = doc.rows.map(function (r) {
      return { DetailType: 'ItemAdjustmentLineDetail', ItemAdjustmentLineDetail: { ItemRef: { value: String(r.id) }, QtyDiff: r.diff } };
    });
  }
  // requestid: لو انقطع الرد وأعاد pqFetch_ الطلب، يعيد QBO المستند نفسه ولا ينشئ ثانيًا
  pqQbo_('post', (doc.up ? '/bill' : '/inventoryadjustment') + '?minorversion=' + PQ.QBO_MINOR_VERSION + '&requestid=' + Utilities.getUuid(), body);
}

/* مورد داخلي لمستندات الزيادة فقط. رصيده صفر دائمًا لأن مجموع كل مستند صفر */
function stockVendor_() {
  const v = qboAll_('Vendor', "DisplayName = '" + STOCK.VENDOR + "'")[0];
  if (v) return String(v.Id);
  if (FORCE_DRY) throw new Error('Dry run: posting is blocked');
  return String(pqQbo_('post', '/vendor?minorversion=' + PQ.QBO_MINOR_VERSION + '&requestid=' + Utilities.getUuid(), { DisplayName: STOCK.VENDOR }).Vendor.Id);
}

/* قيمة حساب المخزون من تقرير الميزانية. لا نقرأ CurrentBalance: يبقى قديمًا لدقائق بعد الترحيل أو الحذف (حدث يوم 2026-12-31) */
function stockAsset_(id) {
  const day = todayCairo_();
  const r = pqQbo_('get', '/reports/BalanceSheet?minorversion=' + PQ.QBO_MINOR_VERSION + '&accounting_method=Accrual&start_date=' + day + '&end_date=' + day);
  let v = 0; // حساب بلا رصيد لا يظهر في التقرير
  (function walk(rows) {
    ((rows && rows.Row) || []).forEach(function (x) {
      [x.ColData, x.Header && x.Header.ColData].forEach(function (c) { if (c && String(c[0].id) === String(id)) v += Number(c[1].value) || 0; });
      walk(x.Rows);
    });
  })(r.Rows);
  return v;
}

function stockSheet_(rows) {
  const ss = pqSpreadsheet_();
  if (!ss) return;
  const sheet = ss.getSheetByName(STOCK.SHEET) || ss.insertSheet(STOCK.SHEET);
  const data = [['المنتج', 'SKU', 'شوبيفاي', 'QuickBooks', 'الفرق', 'التكلفة', 'القيمة', 'ملاحظة']].concat(rows.map(function (r) {
    return [r.name, r.sku, r.shop, r.qbo, r.diff, r.cost, payR2_(r.diff * r.cost), r.note];
  }));
  sheet.clear();
  sheet.getRange(1, 2, data.length, 1).setNumberFormat('@');   // SKU نص حتى لا يضيع الصفر الأول
  sheet.getRange(1, 1, data.length, data[0].length).setValues(data);
  sheet.setFrozenRows(1);
}
