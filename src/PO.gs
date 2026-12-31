/*********************************************************
 * PO.gs — استلام أوامر الشراء من شوبيفاي → Bill في QBO
 * الموعد اليومي بيتدار من الواجهة (cron_po).
 * getQboToken_ موجودة في Bosta.gs (مشتركة لكل الملفات).
 *********************************************************/

// ===== SETTINGS =====
const QBO_BASE = 'https://quickbooks.api.intuit.com';
const PO_RECENT = 50;       // آخر تحويلات بتتراجع زي الأول
const PO_LOOKBACK = 150;    // الأقدم منها (51 لـ 150) بيتعالج بس لو اتستلم من تاريخ البدء أو بعده
const TIMEZONE = 'Africa/Cairo';

// ===== DAILY JOB =====
function dailyRun() {
  const dry = dryRun_('PO_DRY_RUN');
  const props = PropertiesService.getScriptProperties();
  needGoLive_(dry);

  // قبل GO_LIVE_DATE: أي تحويل اتستلم بيتعلّم إنه اتعالج من غير Bill، عشان بعد البدء يتعمل Bill للجديد بس
  // (بيتعلّم حتى في وضع التجربة، وإلا بعد البدء هيتعمل Bill للقديم. زرار التجربة بس اللي مش بيعلّم حاجة)
  if (!FORCE_DRY && beforeGoLive_(todayCairo_())) {
    markExistingAsProcessed();
    return { ok: true, beforeGoLive: goLive_(), note: 'قبل تاريخ البدء: عُلّمت التحويلات المستلمة بأنها مُعالجة دون Bill' };
  }

  if (!dry && !props.getProperty('PROCESSED')) {
    throw new Error('Run markExistingAsProcessed() once first.');
  }

  try {
    getQboToken_(props);
  } catch (e) {
    Logger.log('QBO keepalive failed: ' + e);
  }

  const processed = JSON.parse(props.getProperty('PROCESSED') || '[]');
  const token = getShopifyToken_(props);
  const suppliers = getSuppliersByTransfer_(props, token);

  const received = getReceivedTransfers_(props, token)
    .concat(getOlderReceivedTransfers_(props, token))
    .filter(t => processed.indexOf(t.id) === -1)
    .reverse();

  const done = [], failed = [], oldReceived = [];

  received.forEach(t => {
    try {
      const day = getTransferReceivedDay_(props, token, t.id);
      // اتستلم قبل تاريخ البدء بس اتقرا بعده: زي أي حركة قديمة، مش بيترحّل (زرار التجربة قبل البدء بيعرضه عادي)
      if (day && beforeGoLive_(day) && !beforeGoLive_(todayCairo_())) {
        out_('WARN', 'WARN: ' + t.name + ' استُلم ' + day + ' قبل تاريخ البدء ' + goLive_() + ': لم يُنشأ له Bill. إذا لم يكن في دفاترك القديمة فسجّله يدويًا.');
        if (!dry) {
          processed.push(t.id);
          props.setProperty('PROCESSED', fitJson_(processed.slice(-300)));
        }
        oldReceived.push(t.name);
        return;
      }

      const supplierName = suppliers[t.id];

      if (!supplierName) {
        throw new Error(
          'No supplier found in Shopify purchase order for ' + t.name
        );
      }

      processTransfer_(
        props, token, t.id, t.name, supplierName, day
      );

      if (!dry) {
        processed.push(t.id);
        props.setProperty('PROCESSED', fitJson_(processed.slice(-300)));
      }
      done.push(t.name);

    } catch (err) {
      Logger.log('Failed ' + t.name + ': ' + err);
      failed.push({ transfer: t.name, error: String(err) });
    }
  });

  const out = { ok: !failed.length, dryRun: dry, processed: done, failed: failed };
  if (oldReceived.length) out.oldReceived = oldReceived;
  return out;
}
function poDry() { return withDry_(dailyRun); }

// ===== PROCESS TRANSFER =====
// day = تاريخ الاستلام (yyyy-MM-dd)، وهو تاريخ الـ Bill
function processTransfer_(props, token, id, ref, supplierName, day) {
  const items = getTransferItems_(props, token, id);
  if (!items.length) return;
  if (dryRun_('PO_DRY_RUN')) { createQboBill_(props, items, ref, supplierName, day); return; }   // من غير ما يكتب في تاب PO

  const ss = SpreadsheetApp.openById(
    props.getProperty('SPREAD_SHEET_ID')
  );

  // تاب PO بيتكتب فيه أصناف آخر تحويل اتستلم. لو مش موجود بيتعمل لوحده.
  const sh = ss.getSheetByName('PO') || ss.insertSheet('PO');

  sh.clearContents();

  const rows = [['Product', '', '', 'Qty received', 'SKU']]
    .concat(
      items.map(i => [i.title, '', '', i.qty, i.sku])
    );

  sh.getRange(1, 1, rows.length, 5).setValues(rows);
  SpreadsheetApp.flush();

  createQboBill_(props, items, ref, supplierName, day);
}

// ===== ONE-TIME SETUP =====
// بعد تاريخ البدء، أي تحويل غير معلَّم هو بضاعة تنتظر Bill، فتعليمها كلها يخفيها من الدفاتر
function poMarkLocked_() {
  return !!goLive_() && !beforeGoLive_(todayCairo_()) && !!PropertiesService.getScriptProperties().getProperty('PROCESSED');
}
function markExistingAsProcessed() {
  if (poMarkLocked_()) {
    throw new Error('بدأ العمل الفعلي في ' + goLive_() + '، لذلك لا يمكن اعتبار كل التحويلات مُعالجة: قد تختفي بضاعة مستلمة لم يُنشأ لها Bill. / Not allowed after the go-live date: received goods could be left without a bill.');
  }
  const props = PropertiesService.getScriptProperties();
  const token = getShopifyToken_(props);
  const live = goLive_() && !beforeGoLive_(todayCairo_());

  // بعد البدء (ولم يُعلَّم شيء من قبل): يُعلَّم ما استُلم قبل تاريخ البدء فقط
  const ids = getReceivedTransfers_(props, token).filter(t => {
    if (!live) return true;
    const day = getTransferReceivedDay_(props, token, t.id);
    if (!day) out_('WARN', 'WARN: ' + t.name + ' بلا تاريخ استلام في شوبيفاي، وعُلّم أنه مُعالج. إذا استُلم بعد ' + goLive_() + ' فسجّل فاتورته يدويًا.');
    return !day || beforeGoLive_(day);
  }).map(t => t.id);

  // بنضيف على اللي موجود (مش بنستبدل) عشان تحويل اتعالج قبل كده ما يرجعش تاني
  const old = JSON.parse(props.getProperty('PROCESSED') || '[]');
  ids.forEach(function (id) { if (old.indexOf(id) === -1) old.push(id); });
  props.setProperty('PROCESSED', fitJson_(old.slice(-300)));

  Logger.log(
    'Marked ' + ids.length + ' existing transfers as processed.'
  );
}

// ===== SHOPIFY AUTHENTICATION =====
function getShopifyToken_(props) {
  const shop = props.getProperty('SHOP');

  const res = UrlFetchApp.fetch(
    'https://' + shop + '/admin/oauth/access_token',
    {
      method: 'post',
      payload: {
        grant_type: 'client_credentials',
        client_id: props.getProperty('CLIENT_ID'),
        client_secret: props.getProperty('CLIENT_SECRET')
      },
      muteHttpExceptions: true
    }
  );

  const body = res.getContentText();
  let json = {};

  try {
    json = JSON.parse(body);
  } catch (e) {
    throw new Error(
      'Shopify token HTTP ' + res.getResponseCode() +
      ': ' + body.substring(0, 300)
    );
  }

  if (res.getResponseCode() >= 300 || !json.access_token) {
    throw new Error(
      'Shopify token HTTP ' + res.getResponseCode() +
      ': ' + body.substring(0, 300)
    );
  }

  return json.access_token;
}

// ===== SHOPIFY GRAPHQL =====
function shopifyGql_(props, token, query, variables) {
  const res = UrlFetchApp.fetch(
    'https://' + props.getProperty('SHOP') +
      '/admin/api/' + APP.SHOPIFY_VERSION + '/graphql.json',
    {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'X-Shopify-Access-Token': token
      },
      payload: JSON.stringify({
        query: query,
        variables: variables || {}
      }),
      muteHttpExceptions: true
    }
  );

  const body = res.getContentText();
  const json = JSON.parse(body);

  if (res.getResponseCode() >= 300 || json.errors || !json.data) {
    throw new Error('Shopify response: ' + body);
  }

  return json.data;
}

// ===== PURCHASE ORDER GRAPHQL =====
function shopifyPoGql_(props, token, query, variables) {
  const res = UrlFetchApp.fetch(
    'https://' + props.getProperty('SHOP') +
      '/admin/api/' + APP.SHOPIFY_VERSION + '/graphql.json',
    {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'X-Shopify-Access-Token': token
      },
      payload: JSON.stringify({ query: query, variables: variables || {} }),
      muteHttpExceptions: true
    }
  );

  const body = res.getContentText();
  const json = JSON.parse(body);

  if (res.getResponseCode() >= 300 || json.errors || !json.data) {
    throw new Error('Shopify purchase orders: ' + body);
  }

  return json.data;
}

// ===== SUPPLIER LOOKUP BY TRANSFER =====
function getSuppliersByTransfer_(props, token) {
  const suppliers = {};
  let after = null;
  let hasNextPage = true;

  while (hasNextPage) {
    const data = shopifyPoGql_(props, token, `
      query($after: String) {
        inventoryPurchaseOrders(first: 100, after: $after) {
          pageInfo {
            hasNextPage
            endCursor
          }
          nodes {
            name
            origin {
              supplierName
            }
            transfers(first: 100) {
              nodes {
                id
                name
              }
            }
          }
        }
      }
    `, { after: after });

    const connection = data.inventoryPurchaseOrders;

    connection.nodes.forEach(po => {
      const supplierName =
        po.origin &&
        po.origin.supplierName;

      if (!supplierName) return;

      (po.transfers.nodes || []).forEach(transfer => {
        suppliers[transfer.id] = supplierName;
      });
    });

    hasNextPage = connection.pageInfo.hasNextPage;
    after = connection.pageInfo.endCursor;
  }

  Logger.log(
    'Transfers linked to purchase orders: ' +
    JSON.stringify(suppliers)
  );

  return suppliers;
}

// ===== GET RECEIVED TRANSFERS =====
function getReceivedTransfers_(props, token) {
  const data = shopifyGql_(
    props,
    token,
    `{
      inventoryTransfers(first: ${PO_RECENT}, reverse: true) {
        nodes {
          id
          name
          status
        }
      }
    }`
  );

  return data.inventoryTransfers.nodes.filter(
    t => t.status === 'TRANSFERRED'
  );
}

// تحويل اتعمل من زمان واتستلم قريب ممكن يكون أقدم من آخر 50، فكان بيتنسي.
// الأقدم بيرجع بس لو تاريخ استلامه من GO_LIVE_DATE أو بعده: من غير الشرط ده تحويلات قديمة
// اتقفلت قبل التطبيق (ومش متعلّمة في PROCESSED) كان هيتعمل لها Bill.
function getOlderReceivedTransfers_(props, token) {
  const from = goLive_();
  if (!from) return [];
  const all = [];
  let after = null, more = true;
  while (more && all.length < PO_LOOKBACK) {
    const c = shopifyGql_(props, token, `
      query($after: String) {
        inventoryTransfers(first: 25, after: $after, reverse: true) {
          pageInfo { hasNextPage endCursor }
          nodes { id name status shipments(first: 10) { nodes { dateReceived } } }
        }
      }`, { after: after }).inventoryTransfers;
    c.nodes.forEach(t => all.push(t));
    more = c.pageInfo.hasNextPage;
    after = c.pageInfo.endCursor;
  }
  return all.slice(PO_RECENT, PO_LOOKBACK).filter(t => {
    if (t.status !== 'TRANSFERRED') return false;
    return t.shipments.nodes.some(s => s.dateReceived &&
      Utilities.formatDate(new Date(s.dateReceived), TIMEZONE, 'yyyy-MM-dd') >= from);
  }).map(t => ({ id: t.id, name: t.name, status: t.status }));
}

// آخر يوم اتستلمت فيه شحنة من التحويل، بتوقيت القاهرة. '' = شوبيفاي مرجّعش تاريخ
function getTransferReceivedDay_(props, token, id) {
  const data = shopifyGql_(props, token, `
    query($id: ID!) {
      inventoryTransfer(id: $id) { shipments(first: 100) { nodes { dateReceived } } }
    }`, { id: id });
  if (!data.inventoryTransfer) throw new Error('Transfer not found: ' + id);
  return data.inventoryTransfer.shipments.nodes.filter(s => s.dateReceived)
    .map(s => Utilities.formatDate(new Date(s.dateReceived), TIMEZONE, 'yyyy-MM-dd')).sort().pop() || '';
}

// ===== GET TRANSFER ITEMS =====
const PO_LINE_FIELDS = `
  pageInfo { hasNextPage endCursor }
  nodes {
    acceptedQuantity
    inventoryItem {
      sku
      unitCost { amount }
      variants(first: 1) { nodes { title product { title } } }
    }
  }`;

// كل شحنات التحويل بكل أصنافها (كل الصفحات). لو العدد اللي اتقرا مش مساوي لإجمالي شوبيفاي بيوقف بخطأ.
function getTransferLines_(props, token, id) {
  const lines = [];
  let after = null, more = true;

  while (more) {
    const data = shopifyGql_(props, token, `
      query($id: ID!, $after: String) {
        inventoryTransfer(id: $id) {
          shipments(first: 10, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              name
              totalAcceptedQuantity
              lineItems(first: 100) { ${PO_LINE_FIELDS} }
            }
          }
        }
      }`, { id: id, after: after });

    if (!data.inventoryTransfer) throw new Error('Transfer not found: ' + id);
    const shipments = data.inventoryTransfer.shipments;

    shipments.nodes.forEach(s => {
      let page = s.lineItems, got = page.nodes.slice();
      while (page.pageInfo.hasNextPage) {
        const d = shopifyGql_(props, token, `
          query($id: ID!, $after: String) {
            inventoryShipment(id: $id) {
              lineItems(first: 100, after: $after) { ${PO_LINE_FIELDS} }
            }
          }`, { id: s.id, after: page.pageInfo.endCursor });
        if (!d.inventoryShipment) throw new Error('Shipment not found: ' + s.name);
        page = d.inventoryShipment.lineItems;
        got = got.concat(page.nodes);
      }
      const sum = got.reduce((n, l) => n + (l.acceptedQuantity || 0), 0);
      if (sum !== s.totalAcceptedQuantity) {
        throw new Error('Shipment ' + s.name + ': read ' + sum + ' of ' + s.totalAcceptedQuantity +
          ' accepted units / الأصناف التي قُرئت غير كاملة، ولم يُنشأ أي Bill');
      }
      got.forEach(l => lines.push(l));
    });

    more = shipments.pageInfo.hasNextPage;
    after = shipments.pageInfo.endCursor;
  }
  return lines;
}

function getTransferItems_(props, token, id) {
  const map = {};

  getTransferLines_(props, token, id).forEach(item => {
    const inventoryItem = item.inventoryItem;
    const variant = ((inventoryItem.variants && inventoryItem.variants.nodes) || [])[0];

    const variantTitle =
      variant && variant.title !== 'Default Title'
        ? ' - ' + variant.title
        : '';

    const sku = inventoryItem.sku || '';

    const key = sku ||
      (variant ? variant.product.title + variantTitle : '');

    if (!map[key]) {
      map[key] = {
        title: (variant ? variant.product.title : '') + variantTitle,
        qty: 0,
        sku: sku,
        cost: parseFloat(
          inventoryItem.unitCost
            ? inventoryItem.unitCost.amount
            : 0
        ) || 0
      };
    }

    map[key].qty += item.acceptedQuantity || 0;
  });

  return Object.values(map).filter(item => item.qty > 0);
}

// ===== QUICKBOOKS QUERY =====
function qboQuery_(props, token, query) {
  const url =
    QBO_BASE + '/v3/company/' +
    props.getProperty('QBO_REALM_ID') +
    '/query?minorversion=75&query=' +
    encodeURIComponent(query);

  const res = UrlFetchApp.fetch(url, {
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json'
    },
    muteHttpExceptions: true
  });

  const body = res.getContentText();
  const json = JSON.parse(body);

  if (res.getResponseCode() >= 300 || json.Fault) {
    throw new Error('QBO query failed: ' + body);
  }

  return json.QueryResponse;
}

// ===== FIND QBO VENDOR BY NAME =====
function getQboVendorId_(props, token, supplierName) {
  const escaped = String(supplierName).replace(/'/g, "\\'");

  const result = qboQuery_(
    props,
    token,
    "select Id, DisplayName from Vendor where DisplayName = '" +
      escaped + "'"
  );

  if (!result.Vendor || result.Vendor.length !== 1) {
    throw new Error(
      'Expected exactly one QBO vendor named "' +
      supplierName +
      '". Check the supplier name in Shopify and QuickBooks.'
    );
  }

  return result.Vendor[0].Id;
}

// ===== INVENTORY ACCOUNTS (قابلة للتغيير من الإعدادات) =====
const OFFSET_START_DATE = '2026-10-12'; // bills dated before this posted to Inventory Asset directly

// مفيش رقم افتراضي: نفس الرقم في شركة تانية ممكن يكون حساب مختلف خالص
function poAssetAcc_() {
  return req_('QBO_INVENTORY_ASSET_ACCOUNT_ID');
}
function poOffsetAcc_() {
  return req_('QBO_INVENTORY_OFFSET_ACCOUNT_ID');
}

// ===== CREATE QUICKBOOKS BILL =====
function createQboBill_(props, items, ref, supplierName, day) {
  poAssetAcc_(); poOffsetAcc_();   // لو ناقصين نقف قبل الـ Bill، مش بعده
  if (!day) {
    day = todayCairo_();
    out_('WARN', 'WARN: ' + ref + ' دون تاريخ استلام في شوبيفاي، لذلك تاريخ الـ Bill هو اليوم ' + day);
  }
  const token = getQboToken_(props);
  const vendorId = getQboVendorId_(props, token, supplierName);
  const docNumber = String(ref).substring(0, 21);

  const existing = qboQuery_(
    props, token,
    "select * from Bill where DocNumber = '" + docNumber + "'"
  );

  // Bill already exists (e.g. a retry after a failed journal): just make sure the reclass exists.
  if (existing.Bill && existing.Bill.length) {
    Logger.log('Bill already exists: ' + docNumber);
    const b = existing.Bill[0];
    ensureReclassJournal_(props, token, docNumber, b.TxnDate, b.TotalAmt);
    return;
  }

  const noCost = items.filter(i => !(i.cost > 0)).map(i => i.title + (i.sku ? ' [' + i.sku + ']' : ''));
  if (noCost.length) {
    throw new Error('Items without a cost in Shopify: ' + noCost.join(', '));
  }

  const lines = [];
  const missing = [];

  items.forEach(item => {
    const sku = String(item.sku).replace(/'/g, "\\'");
    const result = qboQuery_(
      props, token, "select Id from Item where Sku = '" + sku + "'"
    );

    if (!result.Item || !result.Item.length) {
      missing.push(item.sku);
      return;
    }

    lines.push({
      DetailType: 'ItemBasedExpenseLineDetail',
      Amount: Math.round(item.qty * item.cost * 100) / 100,   // QBO wants 2 decimals
      ItemBasedExpenseLineDetail: {
        ItemRef: { value: result.Item[0].Id },
        Qty: item.qty,
        UnitPrice: item.cost
      }
    });
  });

  if (missing.length) {
    throw new Error('SKUs not found in QBO: ' + missing.join(', '));
  }
  if (!lines.length) {
    throw new Error('No valid bill lines to create.');
  }

  if (dryRun_('PO_DRY_RUN')) {
    const total = Math.round(lines.reduce((s, l) => s + l.Amount, 0) * 100) / 100;
    Logger.log('DRY Bill ' + docNumber + ' | ' + day + ' | ' + supplierName + ' | ' + lines.length + ' lines | ' + total);
    return;
  }

  const res = UrlFetchApp.fetch(
    QBO_BASE + '/v3/company/' + props.getProperty('QBO_REALM_ID') +
      '/bill?minorversion=75',
    {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      payload: JSON.stringify({
        VendorRef: { value: vendorId },
        DocNumber: docNumber,
        TxnDate: day,
        Line: lines
      }),
      muteHttpExceptions: true
    }
  );

  if (res.getResponseCode() >= 300) {
    throw new Error('QBO bill creation failed: ' + res.getContentText());
  }

  const bill = JSON.parse(res.getContentText()).Bill;
  Logger.log('Bill created: ' + docNumber + ', supplier: ' + supplierName);

  ensureReclassJournal_(props, token, docNumber, bill.TxnDate, bill.TotalAmt);
}

// ===== RECLASS: Inventory Offset -> Inventory Asset (idempotent) =====
function ensureReclassJournal_(props, token, billDocNumber, txnDate, total) {
  const amount = Math.round(Number(total) * 100) / 100;
  if (!(amount > 0)) return;

  const jeDoc = ('RCL-' + billDocNumber).substring(0, 21);

  const found = qboQuery_(
    props, token,
    "select Id from JournalEntry where DocNumber = '" + jeDoc + "'"
  );
  if (found.JournalEntry && found.JournalEntry.length) {
    Logger.log('Reclass journal already exists: ' + jeDoc);
    return;
  }

  if (dryRun_('PO_DRY_RUN')) { Logger.log('DRY reclass journal ' + jeDoc + ' | ' + amount); return; }

  const res = UrlFetchApp.fetch(
    QBO_BASE + '/v3/company/' + props.getProperty('QBO_REALM_ID') +
      '/journalentry?minorversion=75',
    {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      payload: JSON.stringify({
        DocNumber: jeDoc,
        TxnDate: txnDate,
        PrivateNote: 'Reclass Inventory Offset to Inventory Asset for bill ' + billDocNumber,
        Line: [
          {
            DetailType: 'JournalEntryLineDetail',
            Amount: amount,
            Description: 'Bill ' + billDocNumber,
            JournalEntryLineDetail: {
              PostingType: 'Debit',
              AccountRef: { value: poAssetAcc_() }
            }
          },
          {
            DetailType: 'JournalEntryLineDetail',
            Amount: amount,
            Description: 'Bill ' + billDocNumber,
            JournalEntryLineDetail: {
              PostingType: 'Credit',
              AccountRef: { value: poOffsetAcc_() }
            }
          }
        ]
      }),
      muteHttpExceptions: true
    }
  );

  if (res.getResponseCode() >= 300) {
    throw new Error('QBO reclass journal failed: ' + res.getContentText());
  }
  Logger.log('Reclass journal created: ' + jeDoc + ' amount ' + amount);
}

// ===== ONE-TIME: fix bills already posted to Inventory Offset =====
// بس الفواتير من GO_LIVE_DATE وبعده
function reclassExistingBills() {
  needGoLive_(dryRun_('PO_DRY_RUN'));
  const props = PropertiesService.getScriptProperties();
  const token = getQboToken_(props);

  const r = qboQuery_(
    props, token,
    "select * from Bill where TxnDate >= '" + laterDate_(OFFSET_START_DATE, goLive_()) +
    "' and DocNumber like '#T%' maxresults 1000"
  );

  (r.Bill || []).forEach(b => {
    ensureReclassJournal_(props, token, b.DocNumber, b.TxnDate, b.TotalAmt);
  });
}

// ===== DEBUG SHOPIFY TOKEN =====
function debugShopifyToken() {
  const props = PropertiesService.getScriptProperties();
  const shop = props.getProperty('SHOP') || '';
  const id = props.getProperty('CLIENT_ID') || '';
  const secret = props.getProperty('CLIENT_SECRET') || '';

  Logger.log('SHOP: "' + shop + '"');
  Logger.log(
    'CLIENT_ID length: ' + id.length +
    ', starts: "' + id.substring(0, 4) + '"'
  );
  Logger.log('CLIENT_SECRET length: ' + secret.length);

  const res = UrlFetchApp.fetch(
    'https://' + shop + '/admin/oauth/access_token',
    {
      method: 'post',
      payload: {
        grant_type: 'client_credentials',
        client_id: id,
        client_secret: secret
      },
      muteHttpExceptions: true
    }
  );

  const body = res.getContentText()
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

  Logger.log(
    'HTTP ' + res.getResponseCode() +
    ': ' + body.substring(0, 500)
  );
}

// ===== TEST ONE TRANSFER =====
function testOne() {
  needGoLive_(dryRun_('PO_DRY_RUN'));
  if (beforeGoLive_(todayCairo_())) throw new Error('قبل تاريخ البدء ' + goLive_() + ': لا ترحيل / before GO_LIVE_DATE');
  const props = PropertiesService.getScriptProperties();
  const token = getShopifyToken_(props);

  const transfers = getReceivedTransfers_(props, token);

  if (!transfers.length) {
    throw new Error('No received transfers found.');
  }

  const t = transfers[0];
  const suppliers = getSuppliersByTransfer_(props, token);
  const supplierName = suppliers[t.id];

  if (!supplierName) {
    throw new Error(
      'No supplier found for transfer ' + t.name
    );
  }

  const day = getTransferReceivedDay_(props, token, t.id);
  if (day && beforeGoLive_(day)) throw new Error(t.name + ' استُلم ' + day + ' قبل تاريخ البدء ' + goLive_() + ' / received before GO_LIVE_DATE');

  Logger.log(
    'Testing transfer: ' + t.name +
    ', supplier: ' + supplierName
  );

  processTransfer_(
    props, token, t.id, t.name, supplierName, day
  );
}
