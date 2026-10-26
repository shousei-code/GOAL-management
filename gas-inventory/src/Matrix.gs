/**
 * 月ごとの「部門が列」のクロス集計表を組み立てる。
 * 会計の部門別 PL 総括表と同じ並びにそろえてあるので、そのまま見比べられます。
 */

/**
 * @param {string} ym 'yyyy-MM'
 * @param {Object} result aggregate_() の戻り値
 * @return {Array<Array>} そのままシートに貼れる二次元配列
 */
function buildMonthlyMatrix_(ym, result) {
  var depts = DEPARTMENTS;
  var col = {};
  depts.forEach(function (d, i) { col[d] = i; });

  var zeros = function () { return depts.map(function () { return 0; }); };
  var sum = function (arr) { return arr.reduce(function (a, b) { return a + b; }, 0); };

  // --- 商品 × 部門 の 原価 / 数量 ---
  var products = {};
  var productOrder = [];
  var unknownCost = {};

  result.products.forEach(function (p) {
    if (!products[p.sku]) {
      products[p.sku] = { name: p.productName, unitCost: p.unitCost, cost: zeros(), qty: zeros() };
      productOrder.push(p.sku);
    }
    var i = col[p.segment];
    if (i === undefined) return;
    products[p.sku].qty[i] = round_(products[p.sku].qty[i] + p.qty, 4);
    if (p.unknown) unknownCost[p.sku] = true;
    else products[p.sku].cost[i] = round_(products[p.sku].cost[i] + p.cost);
  });

  // 原価の大きい商品から並べる
  productOrder.sort(function (a, b) { return sum(products[b].cost) - sum(products[a].cost); });

  // --- 部門ごとの 送料 / 注文件数 / 口数 ---
  var freight = zeros(), orders = zeros(), packages = zeros();
  result.segments.forEach(function (s) {
    var i = col[s.segment];
    if (i === undefined) return;
    freight[i] = round_(freight[i] + s.freight);
    orders[i] += s.orders;
    packages[i] += s.packages;
  });

  // --- 表の組み立て ---
  var rows = [];
  var push = function (label, values) {
    rows.push([label].concat(values).concat([round_(sum(values), 4)]));
  };
  var blank = function () { rows.push(['']); };

  rows.push([toWareki_(ym) + '　部門別 原価・送料']);
  rows.push(['対象年月: ' + ym + '　/　作成: ' + nowStr_()]);
  blank();

  rows.push([''].concat(depts).concat(['計']));

  rows.push(['▼ 原価（税別）']);
  var costTotal = zeros();
  productOrder.forEach(function (sku) {
    var p = products[sku];
    if (sum(p.cost) === 0 && !unknownCost[sku]) return;
    push('　' + p.name + (unknownCost[sku] ? '（原価未登録）' : ''), p.cost);
    p.cost.forEach(function (v, i) { costTotal[i] = round_(costTotal[i] + v); });
  });
  push('原価 計', costTotal);
  push('送料', freight);
  push('原価＋送料', costTotal.map(function (v, i) { return round_(v + freight[i]); }));

  blank();
  rows.push(['▼ 出荷数量（点）']);
  var qtyTotal = zeros();
  productOrder.forEach(function (sku) {
    var p = products[sku];
    if (sum(p.qty) === 0) return;
    push('　' + p.name, p.qty);
    p.qty.forEach(function (v, i) { qtyTotal[i] = round_(qtyTotal[i] + v, 4); });
  });
  push('数量 計', qtyTotal);

  blank();
  push('注文件数', orders);
  push('出荷口数', packages);

  // --- 注記 ---
  var unknownNames = Object.keys(unknownCost).map(function (sku) { return products[sku].name; });
  var estimated = {};
  result.lines.forEach(function (l) { if (l.fixed !== '確定') estimated[l.orderNo] = true; });
  var estimatedOrders = Object.keys(estimated);

  if (unknownNames.length || estimatedOrders.length) {
    blank();
    rows.push(['▼ 注意']);
    if (unknownNames.length) {
      rows.push(['　原価が未登録のため 0 円で計算した商品: ' + unknownNames.join(' / ')]);
    }
    if (estimatedOrders.length) {
      rows.push(['　数量を推定した注文（合計点数が商品種類数で割り切れない）: ' + estimatedOrders.join(' / ')]);
    }
  }

  // 列数をそろえる（シートに貼るときに形が崩れないように）
  var width = depts.length + 2;
  return rows.map(function (r) {
    var out = r.slice();
    while (out.length < width) out.push('');
    return out;
  });
}
