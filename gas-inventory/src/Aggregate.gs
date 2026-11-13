/**
 * 受注明細 CSV と 送料 CSV から、部門別の原価・数量・送料を組み立てる本体。
 * スプレッドシートに触らない純粋な処理なので、ローカルでもそのまま検証できます。
 */

/**
 * 送料 CSV の「出荷個口数」と「請求金額(税抜)」は、行によって入れ替わって出力されています
 * （出荷サイズが "120,120,140" のような複数口の行）。送料は常に個口数より大きいので、
 * 大きい方を金額、小さい方を個口数として読み取ります。
 */
function normalizeShippingPair_(a, b) {
  var x = toNumber_(a);
  var y = toNumber_(b);
  if (y >= x) return { packages: x, amount: y };     // ヘッダ通り（個口数, 金額）
  return { packages: y, amount: x, swapped: true };  // 入れ替わっている
}

/**
 * 受注明細を注文ごとにまとめ、1 行あたりの数量を推定する。
 *
 * この CSV の「商品点数」は **明細行ごとの数量ではなく注文全体の合計点数** です
 * （セット商品の親行と構成品行に同じ値が入っている）。そのため
 *   1 行あたりの数量 = 注文の合計点数 ÷ 実商品行数
 * として推定し、割り切れない注文は「要確認」に出します。
 *
 * @param {Array<{orderNo:string, productName:string, itemCount:*, shipTo:string}>} rows
 */
function buildOrderLines_(rows, mode) {
  mode = mode || 'ORDER';

  var orders = {};
  var order = [];

  rows.forEach(function (r) {
    var no = normalizeText_(r.orderNo);
    if (no === '') return;

    if (!orders[no]) {
      orders[no] = {
        orderNo: no, shipTo: normalizeText_(r.shipTo), orderer: normalizeText_(r.orderer),
        itemCount: 0, lines: []
      };
      order.push(no);
    }
    if (!orders[no].orderer) orders[no].orderer = normalizeText_(r.orderer);

    var qty = toNumber_(r.itemCount);
    if (mode === 'ORDER') {
      // 合計点数は全行同じ値が入っている想定。食い違う場合は大きい方を採用して印をつける
      if (qty > orders[no].itemCount) {
        if (orders[no].itemCount > 0) orders[no].itemCountConflict = true;
        orders[no].itemCount = qty;
      }
    }

    orders[no].lines.push({
      rawName: normalizeText_(r.productName),
      product: matchProduct_(r.productName, r.sku),
      qty: qty
    });
  });

  var lines = [];
  var issues = [];

  order.forEach(function (no) {
    var o = orders[no];
    var seg = classifyOrder_(no, o.shipTo, o.orderer);
    var dept = seg.dept;

    if (o.itemCountConflict) {
      issues.push({ kind: '点数不一致', orderNo: no, detail: '同じ注文の行で商品点数が揃っていません' });
    }

    var unknownNames = {};
    var items = o.lines.filter(function (l) {
      if (!l.product) { unknownNames[l.rawName] = true; return false; }
      return l.product.type === 'ITEM';
    });
    Object.keys(unknownNames).forEach(function (n) {
      issues.push({ kind: '商品名未登録', orderNo: no, detail: n });
    });

    if (!items.length) {
      issues.push({ kind: '商品なし', orderNo: no, detail: '原価を計上できる商品行がありません' });
      return;
    }

    // 自由が丘シリーズだけの注文は、ブランド独立の 009自由が丘 に振り替える
    var jiyu = items.filter(function (l) { return isJiyugaokaSku_(l.product.sku); }).length;
    if (jiyu > 0) {
      if (jiyu === items.length) {
        dept = DEPT.JIYU;
        seg.note = '';   // 自由が丘として確定したので、取引先が未登録でも注意書きは不要
      } else {
        issues.push({
          kind: '部門判定', orderNo: no,
          detail: '自由が丘シリーズと他ブランドが同じ注文に混在しています（' + dept + ' のままにしました）'
        });
      }
    }

    if (seg.note) issues.push({ kind: '部門判定', orderNo: no, detail: seg.note });

    // 同じ注文に同じ商品が複数行ある場合はまとめる
    var bySku = {};
    var skuOrder = [];
    var addQty = function (product, qty) {
      var sku = product.sku;
      if (!bySku[sku]) { bySku[sku] = { product: product, qty: 0 }; skuOrder.push(sku); }
      bySku[sku].qty += qty;
    };

    var fixed;
    if (mode === 'LINE') {
      // 明細行ごとに数量が入っているので、そのまま使う（推定なし）
      fixed = true;
      items.forEach(function (l) {
        if (l.qty <= 0) {
          issues.push({ kind: '数量不明', orderNo: no, detail: l.product.name + ' の数量が空欄または 0 です' });
        }
        addQty(l.product, l.qty);
      });
    } else {
      // 「商品点数」が注文単位の合計しかないので、商品種類数で割って推定する
      var qty;
      if (o.itemCount <= 0) {
        qty = 0; fixed = false;
        issues.push({ kind: '点数不明', orderNo: no, detail: '商品点数が空欄または 0 です' });
      } else if (o.itemCount % items.length === 0) {
        qty = o.itemCount / items.length; fixed = true;
      } else {
        qty = round_(o.itemCount / items.length, 4); fixed = false;
        issues.push({
          kind: '数量推定不可', orderNo: no,
          detail: '合計 ' + o.itemCount + ' 点 ÷ 商品 ' + items.length + ' 種類 が割り切れません。明細ごとの数量が必要です'
        });
      }
      items.forEach(function (l) { addQty(l.product, qty); });
    }

    skuOrder.forEach(function (sku) {
      var e = bySku[sku];
      var unitCost = e.product.cost;
      if (unitCost === COST_UNKNOWN) {
        issues.push({ kind: '原価未登録', orderNo: no, detail: e.product.name });
      }
      lines.push({
        orderNo: no,
        segment: dept,
        partner: seg.partner,
        shipTo: o.shipTo,
        sku: sku,
        productName: e.product.name,
        qty: round_(e.qty, 4),
        unitCost: unitCost === COST_UNKNOWN ? '' : unitCost,
        cost: unitCost === COST_UNKNOWN ? '' : round_(unitCost * e.qty),
        fixed: fixed ? '確定' : '要確認'
      });
    });
  });

  return { lines: lines, issues: issues, orders: orders };
}

/**
 * 送料 CSV を部門つきに整える。
 * @param {Array<{orderNo:string, orderer:string, shipTo:string, size:string, col6:*, col7:*}>} rows
 */
function buildShipments_(rows) {
  var out = [];
  var issues = [];

  rows.forEach(function (r) {
    var no = normalizeText_(r.orderNo);
    if (no === '') return;
    var shipTo = normalizeText_(r.shipTo);
    var seg = classifyOrder_(no, shipTo, normalizeText_(r.orderer));
    var pair = normalizeShippingPair_(r.col6, r.col7);

    if (pair.swapped) {
      issues.push({ kind: '列の入れ替わり', orderNo: no, detail: '個口数と請求金額が逆に出力されていたため読み替えました' });
    }
    out.push({
      orderNo: no,
      segment: seg.dept,
      partner: seg.partner,
      orderer: normalizeText_(r.orderer),
      shipTo: shipTo,
      size: normalizeText_(r.size),
      packages: pair.packages,
      freight: pair.amount
    });
  });

  return { shipments: out, issues: issues };
}

/** 明細と送料を突き合わせ、部門別・商品別に集計する */
function aggregate_(detailRows, shipRows, quantityMode) {
  var built = buildOrderLines_(detailRows, quantityMode);
  var ship = buildShipments_(shipRows);
  var issues = built.issues.concat(ship.issues);

  var detailOrders = {};
  built.lines.forEach(function (l) { detailOrders[l.orderNo] = l.segment; });

  // 送料は受注明細側で確定した部門に合わせる（自由が丘への振り替えなどを反映するため）
  ship.shipments.forEach(function (s) {
    if (detailOrders[s.orderNo]) s.segment = detailOrders[s.orderNo];
  });
  var shipOrders = {};
  ship.shipments.forEach(function (s) { shipOrders[s.orderNo] = true; });

  Object.keys(detailOrders).forEach(function (no) {
    if (!shipOrders[no]) issues.push({ kind: '送料なし', orderNo: no, detail: '受注明細にあるが送料 CSV に無い注文です' });
  });
  ship.shipments.forEach(function (s) {
    if (!detailOrders[s.orderNo]) {
      issues.push({ kind: '明細なし', orderNo: s.orderNo, detail: '送料 CSV にあるが受注明細に無い注文です' });
    }
  });

  // --- 部門別 ---
  var seg = {};
  var touchSeg = function (name) {
    if (!seg[name]) {
      seg[name] = {
        segment: name, orders: {}, qty: 0, cost: 0,
        freight: 0, packages: 0, shipOrders: 0, costUnknownQty: 0
      };
    }
    return seg[name];
  };

  built.lines.forEach(function (l) {
    var s = touchSeg(l.segment);
    s.orders[l.orderNo] = true;
    s.qty = round_(s.qty + l.qty, 4);
    if (l.cost === '') s.costUnknownQty = round_(s.costUnknownQty + l.qty, 4);
    else s.cost = round_(s.cost + l.cost);
  });

  ship.shipments.forEach(function (s0) {
    var s = touchSeg(s0.segment);
    s.orders[s0.orderNo] = true;
    s.freight = round_(s.freight + s0.freight);
    s.packages += s0.packages;
    s.shipOrders++;
  });

  var segments = Object.keys(seg).sort().map(function (name) {
    var s = seg[name];
    return {
      segment: name,
      orders: Object.keys(s.orders).length,
      qty: s.qty,
      cost: s.cost,
      costUnknownQty: s.costUnknownQty,
      shipOrders: s.shipOrders,
      packages: s.packages,
      freight: s.freight,
      total: round_(s.cost + s.freight)
    };
  });

  // --- 部門 × 商品 別 ---
  var prod = {};
  var prodOrder = [];
  built.lines.forEach(function (l) {
    var key = l.segment + '\u0001' + l.sku;
    if (!prod[key]) {
      prod[key] = { segment: l.segment, sku: l.sku, productName: l.productName, unitCost: l.unitCost, qty: 0, cost: 0, unknown: false };
      prodOrder.push(key);
    }
    prod[key].qty = round_(prod[key].qty + l.qty, 4);
    if (l.cost === '') prod[key].unknown = true;
    else prod[key].cost = round_(prod[key].cost + l.cost);
  });

  var products = prodOrder.map(function (k) { return prod[k]; }).sort(function (a, b) {
    if (a.segment !== b.segment) return a.segment < b.segment ? -1 : 1;
    return b.qty - a.qty;
  });

  // --- 取引先（サロン）別 ---
  var part = {};
  built.lines.forEach(function (l) {
    var key = l.segment + '\u0001' + l.partner;
    if (!part[key]) part[key] = { segment: l.segment, partner: l.partner, qty: 0, cost: 0, freight: 0 };
    part[key].qty = round_(part[key].qty + l.qty, 4);
    if (l.cost !== '') part[key].cost = round_(part[key].cost + l.cost);
  });
  ship.shipments.forEach(function (s) {
    var key = s.segment + '\u0001' + s.partner;
    if (!part[key]) part[key] = { segment: s.segment, partner: s.partner, qty: 0, cost: 0, freight: 0 };
    part[key].freight = round_(part[key].freight + s.freight);
  });
  var partners = Object.keys(part).map(function (k) { return part[k]; }).sort(function (a, b) {
    if (a.segment !== b.segment) return a.segment < b.segment ? -1 : 1;
    return (b.cost + b.freight) - (a.cost + a.freight);
  });

  return {
    lines: built.lines,
    shipments: ship.shipments,
    segments: segments,
    products: products,
    partners: partners,
    issues: issues
  };
}
