/** 原価の計算と、在庫シートの再構築 */

/**
 * 仕入明細・出荷明細から原価を計算し直す。
 * 出荷明細の「原価単価 / 売上原価 / 粗利」と、在庫・月次集計シートを総入れ替えする。
 */
function recalculate() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('他の処理が実行中です');
  try {
    var method = CONFIG.COSTING_METHOD;
    var purchases = readRows_(SHEETS.PURCHASE);
    var shipments = readRows_(SHEETS.SHIPMENT);

    var master = {};
    readRows_(SHEETS.MASTER).forEach(function (m) {
      master[normalizeText_(m['SKU'])] = m;
    });

    var computed = computeCosts_(purchases, shipments, master, method);
    writeShipmentCosts_(shipments, computed.updates);
    rebuildStock_(computed.state, master, method, computed.periodAvg);
    rebuildMonthly_();

    return { skus: Object.keys(computed.state).length, shipments: shipments.length };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 原価計算の本体（シートに触らない純粋な処理なのでテストしやすい）。
 *
 * @param {Array<Object>} purchases 仕入明細の行
 * @param {Array<Object>} shipments 出荷明細の行
 * @param {Object} master           SKU -> 商品マスタ行
 * @param {string} method           MOVING_AVERAGE | LAST_PURCHASE | PERIOD_AVERAGE
 * @return {{state: Object, updates: Object, periodAvg: Object}}
 */
function computeCosts_(purchases, shipments, master, method) {
  var periodAvg = computePeriodAverage_(purchases);

  // 日付順に仕入と出荷を 1 本の時系列にまとめる（同じ日なら仕入を先に処理する）
  var events = [];
  purchases.forEach(function (p) {
    events.push({
      t: toDate_(p['日付']), order: 0, type: 'IN',
      sku: normalizeText_(p['SKU']),
      qty: toNumber_(p['数量']),
      cost: toNumber_(p['取得原価合計']),
      unit: toNumber_(p['取得単価'])
    });
  });
  shipments.forEach(function (s) {
    events.push({
      t: toDate_(s['日付']), order: 1, type: 'OUT',
      sku: normalizeText_(s['SKU']),
      qty: toNumber_(s['数量']),
      row: s
    });
  });
  events.sort(function (a, b) {
    var ta = a.t ? a.t.getTime() : 0;
    var tb = b.t ? b.t.getTime() : 0;
    return ta === tb ? a.order - b.order : ta - tb;
  });

  var state = {};   // sku -> { qty, value, avg, lastUnit, inQty, outQty }
  var get = function (sku) {
    if (!state[sku]) {
      state[sku] = { qty: 0, value: 0, avg: 0, lastUnit: 0, inQty: 0, outQty: 0 };
    }
    return state[sku];
  };

  var costOf = function (sku, st) {
    if (method === 'LAST_PURCHASE') return st.lastUnit || st.avg;
    if (method === 'PERIOD_AVERAGE') return periodAvg[sku] !== undefined ? periodAvg[sku] : st.avg;
    return st.avg;
  };

  var updates = {};   // 出荷明細の行番号 -> [原価単価, 売上原価, 粗利]

  events.forEach(function (e) {
    if (!e.sku) return;
    var st = get(e.sku);

    if (e.type === 'IN') {
      st.qty += e.qty;
      st.value = round_(st.value + e.cost);
      st.avg = st.qty > 0 ? round_(st.value / st.qty) : st.avg;
      if (e.unit) st.lastUnit = e.unit;
      st.inQty += e.qty;
      return;
    }

    var unit = costOf(e.sku, st);
    if (!unit) unit = toNumber_(master[e.sku] && master[e.sku]['標準原価']);

    var cogs = round_(unit * e.qty);
    var r = e.row;
    var profit = round_(
      toNumber_(r['売上金額']) + toNumber_(r['送料(顧客負担)'])
      - cogs - toNumber_(r['送料(実費)']) - toNumber_(r['手数料'])
    );
    updates[r._row] = [round_(unit), cogs, profit];

    st.qty -= e.qty;
    st.value = round_(st.value - cogs);
    st.outQty += e.qty;
  });

  return { state: state, updates: updates, periodAvg: periodAvg };
}

/** 総平均法：対象データ全体の仕入から SKU ごとの平均単価を出す */
function computePeriodAverage_(purchases) {
  var agg = {};
  purchases.forEach(function (p) {
    var sku = normalizeText_(p['SKU']);
    if (!sku) return;
    if (!agg[sku]) agg[sku] = { qty: 0, value: 0 };
    agg[sku].qty += toNumber_(p['数量']);
    agg[sku].value += toNumber_(p['取得原価合計']);
  });
  var out = {};
  Object.keys(agg).forEach(function (sku) {
    out[sku] = agg[sku].qty > 0 ? round_(agg[sku].value / agg[sku].qty) : 0;
  });
  return out;
}

/** 出荷明細の原価系 3 列をまとめて書き戻す */
function writeShipmentCosts_(shipments, updates) {
  if (!shipments.length) return;
  var sh = getSheet_(SHEETS.SHIPMENT);
  var startCol = HEADERS[SHEETS.SHIPMENT].indexOf('原価単価') + 1;
  var first = shipments[0]._row;
  var values = shipments.map(function (s) {
    return updates[s._row] || ['', '', ''];
  });
  sh.getRange(first, startCol, values.length, 3).setValues(values);
}

/** 在庫シートを作り直す */
function rebuildStock_(state, master, method, periodAvg) {
  var prevCount = {};
  readRows_(SHEETS.STOCK).forEach(function (r) {
    prevCount[normalizeText_(r['SKU'])] = r['実地棚卸'];   // 手入力した棚卸数は引き継ぐ
  });
  var sh = clearBody_(SHEETS.STOCK);

  var stamp = nowStr_();
  var rows = Object.keys(state).sort().map(function (sku) {
    var st = state[sku];
    var unit;
    if (method === 'LAST_PURCHASE') unit = st.lastUnit || st.avg;
    else if (method === 'PERIOD_AVERAGE') unit = periodAvg[sku] || st.avg;
    else unit = st.qty > 0 ? round_(st.value / st.qty) : st.avg;

    var theoretical = round_(st.inQty - st.outQty, 4);
    var counted = prevCount[sku];
    var diff = (counted === '' || counted === null || counted === undefined)
      ? '' : round_(toNumber_(counted) - theoretical, 4);

    return [
      sku,
      (master[sku] && master[sku]['商品名']) || '',
      st.inQty, st.outQty, theoretical,
      counted === undefined ? '' : counted,
      diff,
      round_(unit),
      round_(unit * theoretical),
      stamp
    ];
  });

  if (rows.length) {
    sh.getRange(2, 1, rows.length, HEADERS[SHEETS.STOCK].length).setValues(rows);
  }
}
