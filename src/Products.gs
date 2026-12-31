/**
 * PRODUCTS TO QBO — Shopify → QuickBooks Online product sync (no inventory)
 *
 * Every name starts with "pq" / "PQ" so it can't clash with other code.
 * Match key: SKU (case-insensitive). Shopify is the master.
 *
 *   Shopify                         QBO Item
 *   product title + variant title → Name
 *   variant SKU                   → Sku
 *   variant price                 → UnitPrice
 *   inventory item unit cost      → PurchaseCost
 *   (quantity is NOT synced here, see Stock.gs; new QBO items are created with quantity 0)
 *
 * HOW IT RUNS
 *   Once a day (cron_pqDaily) or from the dashboard button: pqSyncAll() compares every variant.
 *
 * QBO token: uses the shared getQboToken_() in Bosta.gs.
 */

const PQ = {
  QBO_MINOR_VERSION: '75',
  QBO_API_BASE: 'https://quickbooks.api.intuit.com/v3/company',
  MAX_RUN_MS: 4 * 60 * 1000,           // stop well before Apps Script's 6-minute limit (run again to continue)
  ISSUES_SHEET: 'QBO Sync Issues',     // full sync (rewritten each run)
  DEFAULT_INV_START_DATE: '2026-10-01'
};


/* ============================================================
   FULL SYNC (daily safety net / first load)
   ============================================================ */

function pqDryRun() {
  return pqRunLocked_({ dryRun: true });
}

function pqSyncAll() {
  return pqRunLocked_({ dryRun: dryRun_('PRODUCTS_DRY_RUN') });
}

function pqRunLocked_(options) {
  // نفس السكريبت مش بيشتغل مرتين مع بعض: القفل في runLogged_ (Core.gs)، فمفيش قفل هنا يعطّل باقي السكريبتات
  {
    const summary = pqRun_(options);

    Logger.log(JSON.stringify({
      dryRun: summary.dryRun,
      totalProcessed: summary.totalProcessed,
      created: summary.created,
      updated: summary.updated,
      noChanges: summary.noChanges,
      skipped: summary.skipped,
      failed: summary.failed,
      timedOut: summary.timedOut
    }, null, 2));

    return summary;
  }
}

function pqRun_(options) {
  const startedAt = Date.now();
  const variants = pqGetAllShopifyVariants_();
  const qbo = pqLoadQboItems_();
  const seenSkus = {};
  const issues = [];

  const summary = {
    dryRun: options.dryRun,
    totalProcessed: 0,
    created: 0,
    updated: 0,
    noChanges: 0,
    skipped: 0,                        // SKU ناقص أو مكرر: محتاج تعديل في شوبيفاي، مش عطل
    failed: 0,
    timedOut: false
  };

  for (let i = 0; i < variants.length; i++) {
    if (Date.now() - startedAt > PQ.MAX_RUN_MS) {
      summary.timedOut = true;         // just run again: finished items cost no API calls
      out_('WARN', 'WARN: توقفت قبل حد الـ 6 دقائق بعد ' + i + ' من ' + variants.length + ' منتج. اضغط الزر مرة أخرى للمتابعة.');
      break;
    }

    const result = pqSyncVariant_(variants[i], qbo, seenSkus, options);
    summary.totalProcessed++;

    if (!result.ok) {
      if (result.action === 'skipped') summary.skipped++; else summary.failed++;
      issues.push(result);
    } else if (result.action === 'created') {
      summary.created++;
    } else if (result.action === 'updated') {
      summary.updated++;
    } else {
      summary.noChanges++;
    }
  }

  pqWriteIssues_(issues);

  return summary;
}

function pqGetAllShopifyVariants_() {
  const query = `
    query PqVariants($cursor: String) {
      productVariants(first: 100, after: $cursor) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          sku
          title
          price
          product {
            id
            title
            status
          }
          inventoryItem {
            id
            unitCost {
              amount
            }
          }
        }
      }
    }
  `;

  const all = [];
  let cursor = null;
  let hasNextPage = true;

  while (hasNextPage) {
    const body = pqShopify_(query, { cursor: cursor });
    const connection = body.data.productVariants;

    connection.nodes.forEach(function (variant) {
      if (variant.product && variant.product.status !== 'ARCHIVED') {
        all.push(variant);
      }
    });

    hasNextPage = connection.pageInfo.hasNextPage;
    cursor = connection.pageInfo.endCursor;

    if (hasNextPage) Utilities.sleep(700);
  }

  return all;
}


/* ============================================================
   SYNC ONE VARIANT (shared by webhook and full sync)
   ============================================================ */

function pqSyncVariant_(variant, qbo, seenSkus, options) {
  let sku = pqText_(variant.sku);
  if (sku === '0') sku = '';           // "0" is a placeholder, not a real SKU

  const base = {
    shopifyVariantId: variant.id,
    productTitle: variant.product.title,
    variantTitle: variant.title,
    sku: sku
  };

  if (!sku) {
    return Object.assign(base, {
      ok: false, action: 'skipped',
      error: 'Shopify variant has no SKU'
    });
  }

  const skuKey = sku.toLowerCase();

  if (seenSkus[skuKey]) {
    return Object.assign(base, {
      ok: false, action: 'skipped',
      error: 'Duplicate SKU in Shopify (first used by: ' + seenSkus[skuKey] + ')'
    });
  }
  seenSkus[skuKey] = variant.product.title;

  const data = {
    sku: sku,
    name: pqBuildName_(variant),
    price: Number(variant.price) || 0,
    cost:
      variant.inventoryItem && variant.inventoryItem.unitCost
        ? Number(variant.inventoryItem.unitCost.amount) || 0
        : 0
  };

  try {
    let item = qbo.bySku[skuKey] || null;

    // No SKU match → maybe an item with the same name and no SKU yet.
    if (!item) {
      const sameName = qbo.byName[data.name.toLowerCase()];

      if (sameName) {
        const existingSku = pqText_(sameName.Sku);

        if (existingSku && existingSku.toLowerCase() !== skuKey) {
          return Object.assign(base, {
            ok: false, action: 'skipped',
            qboName: sameName.Name,
            qboSku: sameName.Sku,
            error: 'QBO item with the same name already exists for a different SKU'
          });
        }

        item = sameName;
      }
    }

    if (!item) {
      return Object.assign(base, pqCreateItem_(data, qbo, options));
    }

    return Object.assign(base, pqUpdateItem_(item, data, qbo, options));
  } catch (err) {
    return Object.assign(base, {
      ok: false, action: 'failed',
      error: String(err)
    });
  }
}

function pqCreateItem_(data, qbo, options) {
  if (options.dryRun) {
    return { ok: true, action: 'created', dryRun: true };
  }

  const payload = {
    Name: data.name,
    Sku: data.sku,
    Type: 'Inventory',
    TrackQtyOnHand: true,
    QtyOnHand: 0,                      // QBO requires a start quantity; stock is not synced
    InvStartDate: pqProp_('QBO_INV_START_DATE') || PQ.DEFAULT_INV_START_DATE,
    IncomeAccountRef: { value: pqProp_('QBO_INCOME_ACCOUNT_ID', true) },
    ExpenseAccountRef: { value: pqProp_('QBO_EXPENSE_ACCOUNT_ID', true) },
    AssetAccountRef: { value: pqProp_('QBO_ASSET_ACCOUNT_ID', true) }
  };

  if (data.price > 0) payload.UnitPrice = data.price;
  if (data.cost > 0) payload.PurchaseCost = data.cost;

  const created = pqQbo_('post', '/item?minorversion=' + PQ.QBO_MINOR_VERSION, payload);
  pqIndexItem_(qbo, created.Item);

  return { ok: true, action: 'created', qboItemId: created.Item.Id };
}

/**
 * Sparse update: only the fields we send change. Quantity is never touched.
 */
function pqUpdateItem_(item, data, qbo, options) {
  const changed = [];

  const payload = {
    Id: item.Id,
    SyncToken: item.SyncToken,
    sparse: true,
    Name: item.Name,
    Type: item.Type
  };

  if (data.name && data.name !== item.Name) {
    payload.Name = data.name;
    changed.push('name');
  }

  if (pqText_(item.Sku).toLowerCase() !== data.sku.toLowerCase()) {
    payload.Sku = data.sku;
    changed.push('sku');
  }

  if (data.price > 0 && data.price !== Number(item.UnitPrice || 0)) {
    payload.UnitPrice = data.price;
    changed.push('price');
  }

  if (data.cost > 0 && data.cost !== Number(item.PurchaseCost || 0)) {
    payload.PurchaseCost = data.cost;
    changed.push('cost');
  }

  if (changed.length === 0) {
    return { ok: true, action: 'no_changes', qboItemId: item.Id };
  }

  if (options.dryRun) {
    return { ok: true, action: 'updated', dryRun: true, changed: changed };
  }

  const updated = pqQbo_('post', '/item?minorversion=' + PQ.QBO_MINOR_VERSION, payload);
  pqIndexItem_(qbo, updated.Item);

  return {
    ok: true,
    action: 'updated',
    qboItemId: updated.Item.Id,
    changed: changed
  };
}

/**
 * QBO names: max 100 chars, no colons, no tabs/newlines.
 */
function pqBuildName_(variant) {
  const product = pqText_(variant.product.title);
  const variantTitle = pqText_(variant.title);

  let name =
    !variantTitle ||
    variantTitle.toLowerCase() === 'default title' ||
    variantTitle === product
      ? product
      : product + ' - ' + variantTitle;

  name = name.replace(/[:\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

  return name.length > 100 ? name.substring(0, 100).trim() : name;
}


/* ============================================================
   SHOPIFY API
   ============================================================ */

function pqShopify_(query, variables) {
  const url =
    'https://' + pqProp_('SHOP', true) +
    '/admin/api/' + APP.SHOPIFY_VERSION + '/graphql.json';

  for (let attempt = 1; attempt <= 4; attempt++) {
    const response = pqFetch_(url, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'X-Shopify-Access-Token': pqShopifyToken_() },
      payload: JSON.stringify({ query: query, variables: variables || {} })
    });

    if (response.getResponseCode() !== 200) {
      throw new Error(
        'Shopify HTTP ' + response.getResponseCode() + ': ' +
        response.getContentText()
      );
    }

    const body = JSON.parse(response.getContentText());

    if (body.errors) {
      const throttled = JSON.stringify(body.errors).indexOf('THROTTLED') !== -1;

      if (throttled && attempt < 4) {
        Utilities.sleep(attempt * 2000);
        continue;
      }

      throw new Error('Shopify GraphQL error: ' + JSON.stringify(body.errors));
    }

    return body;
  }

  throw new Error('Shopify request failed after retries');
}

function pqShopifyToken_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('shopify_access_token');
  if (cached) return cached;

  const response = pqFetch_(
    'https://' + pqProp_('SHOP', true) + '/admin/oauth/access_token',
    {
      method: 'post',
      contentType: 'application/x-www-form-urlencoded',
      payload: {
        client_id: pqProp_('CLIENT_ID', true),
        client_secret: pqProp_('CLIENT_SECRET', true),
        grant_type: 'client_credentials'
      }
    }
  );

  const body = JSON.parse(response.getContentText());

  if (response.getResponseCode() !== 200 || !body.access_token) {
    throw new Error(
      'Shopify token request failed HTTP ' + response.getResponseCode() +
      ': ' + response.getContentText()
    );
  }

  cache.put('shopify_access_token', body.access_token, 21600);
  return body.access_token;
}


/* ============================================================
   QBO API
   ============================================================ */

function pqLoadQboItems_() {
  const qbo = { bySku: {}, byName: {} };
  const pageSize = 1000;
  let start = 1;

  while (true) {
    const query =
      'SELECT * FROM Item WHERE Active IN (true, false) ' +
      'STARTPOSITION ' + start + ' MAXRESULTS ' + pageSize;

    const body = pqQbo_(
      'get',
      '/query?query=' + encodeURIComponent(query) +
        '&minorversion=' + PQ.QBO_MINOR_VERSION
    );

    const items = (body.QueryResponse && body.QueryResponse.Item) || [];
    items.forEach(function (item) { pqIndexItem_(qbo, item); });

    if (items.length < pageSize) break;
    start += pageSize;
  }

  return qbo;
}

function pqIndexItem_(qbo, item) {
  if (!item) return;

  const sku = pqText_(item.Sku).toLowerCase();
  const name = pqText_(item.Name).toLowerCase();

  if (sku) qbo.bySku[sku] = item;
  if (name) qbo.byName[name] = item;
}

function pqQbo_(method, path, payload) {
  const options = {
    method: method,
    headers: {
      Authorization: 'Bearer ' + pqQboToken_(),
      Accept: 'application/json'
    }
  };

  if (payload) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);
  }

  const response = pqFetch_(
    PQ.QBO_API_BASE + '/' + pqProp_('QBO_REALM_ID', true) + path,
    options
  );

  if (response.getResponseCode() !== 200) {
    throw new Error(
      'QBO HTTP ' + response.getResponseCode() + ': ' + response.getContentText()
    );
  }

  return JSON.parse(response.getContentText());
}

// One shared QBO token for the whole project (avoids two refresh-token rotations).
function pqQboToken_() {
  return getQboToken_();
}


/* ============================================================
   ISSUE SHEETS
   ============================================================ */

function pqSpreadsheet_() {
  const id = pqProp_('SHEET_ID') || pqProp_('SPREAD_SHEET_ID');
  return id ? SpreadsheetApp.openById(id) : null;
}

function pqWriteIssues_(issues) {
  const ss = pqSpreadsheet_();
  if (!ss) return;

  const sheet =
    ss.getSheetByName(PQ.ISSUES_SHEET) || ss.insertSheet(PQ.ISSUES_SHEET);

  sheet.clear();

  const rows = [[
    'Product', 'Variant', 'SKU', 'Issue',
    'QBO name', 'QBO SKU', 'Shopify variant ID'
  ]];

  issues.forEach(function (r) { rows.push(pqIssueRow_(r)); });

  const range = sheet.getRange(1, 1, rows.length, rows[0].length);
  range.setNumberFormat('@');          // keep SKUs like 0911171 as text
  range.setValues(rows);
  sheet.setFrozenRows(1);
}


function pqIssueRow_(r) {
  return [
    r.productTitle || '', r.variantTitle || '', r.sku || '', r.error || '',
    r.qboName || '', r.qboSku || '', r.shopifyVariantId || ''
  ];
}


/* ============================================================
   HELPERS
   ============================================================ */

function pqProp_(name, required) {
  const value = PropertiesService.getScriptProperties().getProperty(name);

  if (required && !value) {
    throw new Error('Missing Script Property: ' + name);
  }

  return value || '';
}

function pqText_(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}


/**
 * UrlFetchApp with retries on 429 / 5xx.
 */
function pqFetch_(url, options) {
  options.muteHttpExceptions = true;

  let response;

  for (let attempt = 1; attempt <= 4; attempt++) {
    response = UrlFetchApp.fetch(url, options);
    const code = response.getResponseCode();

    if (code !== 429 && code < 500) return response;

    Utilities.sleep(attempt * 2000);
  }

  return response;
}
