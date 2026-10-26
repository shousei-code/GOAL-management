/**
 * 受注明細 CSV と 送料 CSV をローカルで集計して結果を表示する。
 * GAS に載せる前の確認用で、計算ロジックは src/*.gs と同一です。
 *
 *   node tools/analyze.js <csv1> <csv2> [--csv 出力先ディレクトリ]
 *
 * 2 つの CSV はヘッダを見て自動で「明細」「送料」に振り分けます。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const env = require('./gas-env');

env.installStubs();
env.loadSources(['Config.gs', 'Utils.gs', 'Catalog.gs', 'Aggregate.gs']);

const args = process.argv.slice(2);
const csvOutIdx = args.indexOf('--csv');
const csvOutDir = csvOutIdx >= 0 ? args[csvOutIdx + 1] : null;
const skipIdx = csvOutIdx >= 0 ? csvOutIdx + 1 : -1;
const files = args.filter((a, i) => !a.startsWith('--') && i !== skipIdx);

if (files.length < 2) {
  console.error('使い方: node tools/analyze.js <明細CSV> <送料CSV> [--csv 出力先]');
  process.exit(1);
}

/** ヘッダを見て明細／送料を判定し、列位置を解決する */
function classifyCsv(file) {
  const table = Utilities.parseCsv(env.readCsvText(file));
  const header = table[0].map((h) => normalizeText_(h));
  const col = (...names) => {
    for (const n of names) {
      const i = header.indexOf(n);
      if (i >= 0) return i;
    }
    return -1;
  };
  const body = table.slice(1).filter((r) => r.join('') !== '');

  if (col('請求金額(税抜)', '請求金額（税抜）', '請求金額') >= 0 || col('出荷サイズ') >= 0) {
    const c = {
      orderNo: col('注文番号'), orderer: col('注文者名'), shipTo: col('送付先名'),
      size: col('出荷サイズ'), packages: col('出荷個口数'),
      amount: col('請求金額(税抜)', '請求金額（税抜）', '請求金額')
    };
    return {
      kind: 'SHIPPING', file,
      rows: body.map((r) => ({
        orderNo: r[c.orderNo], orderer: r[c.orderer], shipTo: r[c.shipTo],
        size: r[c.size], col6: r[c.packages], col7: r[c.amount]
      }))
    };
  }

  const c = {
    orderNo: col('注文番号'), productName: col('商品名'),
    itemCount: col('商品点数', '点数', '数量'), shipTo: col('送付先名')
  };
  return {
    kind: 'DETAIL', file,
    rows: body.map((r) => ({
      orderNo: r[c.orderNo], productName: r[c.productName],
      itemCount: r[c.itemCount], shipTo: r[c.shipTo]
    }))
  };
}

const parsed = files.map(classifyCsv);
const detail = parsed.find((p) => p.kind === 'DETAIL');
const shipping = parsed.find((p) => p.kind === 'SHIPPING');
if (!detail || !shipping) {
  console.error('明細 CSV と 送料 CSV の両方が必要です');
  process.exit(1);
}

const result = aggregate_(detail.rows, shipping.rows);
const yen = (n) => (n === '' ? '-' : '¥' + Number(n).toLocaleString('ja-JP'));
const num = (n) => Number(n).toLocaleString('ja-JP');

function table(rows) {
  if (!rows.length) return '  (なし)';
  const keys = Object.keys(rows[0]);
  const w = keys.map((k) => Math.max(strWidth(k), ...rows.map((r) => strWidth(String(r[k])))));
  const line = (cells) => '  ' + cells.map((c, i) => pad(String(c), w[i])).join('  ');
  return [line(keys), '  ' + w.map((n) => '-'.repeat(n)).join('  '), ...rows.map((r) => line(keys.map((k) => r[k])))].join('\n');
}
function strWidth(s) {
  let n = 0;
  for (const ch of String(s)) n += /[　-鿿！-｠゠-ヿ]/.test(ch) ? 2 : 1;
  return n;
}
function pad(s, width) { return s + ' '.repeat(Math.max(0, width - strWidth(s))); }

console.log('\n================ 部門別サマリー ================');
console.log(table(result.segments.map((s) => ({
  部門: s.segment, 注文数: s.orders, 商品点数: num(s.qty),
  原価: yen(s.cost), 送料: yen(s.freight), 口数: s.packages, '原価+送料': yen(s.total)
}))));

const totals = result.segments.reduce((a, s) => ({
  orders: a.orders + s.orders, qty: a.qty + s.qty, cost: a.cost + s.cost,
  freight: a.freight + s.freight, packages: a.packages + s.packages
}), { orders: 0, qty: 0, cost: 0, freight: 0, packages: 0 });
console.log(`\n  合計: 注文 ${totals.orders} 件 / ${num(totals.qty)} 点 / 原価 ${yen(totals.cost)} / 送料 ${yen(totals.freight)} (${totals.packages} 口) / 計 ${yen(totals.cost + totals.freight)}`);

console.log('\n================ 取引先別 ================');
console.log(table(result.partners
  .filter((p) => p.segment !== SEGMENT.EC)
  .map((p) => ({ 部門: p.segment, 取引先: p.partner, 点数: num(p.qty), 原価: yen(p.cost), 送料: yen(p.freight), 計: yen(p.cost + p.freight) }))));

console.log('\n================ 部門 × 商品別 ================');
console.log(table(result.products.map((p) => ({
  部門: p.segment, 商品: p.productName, 数量: num(p.qty),
  原価単価: p.unitCost === '' ? '未登録' : yen(p.unitCost), 原価: p.unknown ? '要確認' : yen(p.cost)
}))));

console.log('\n================ 要確認 ================');
const grouped = {};
result.issues.forEach((i) => { (grouped[i.kind] = grouped[i.kind] || []).push(i); });
Object.keys(grouped).forEach((kind) => {
  console.log(`\n[${kind}] ${grouped[kind].length} 件`);
  const seen = new Set();
  grouped[kind].forEach((i) => {
    const key = i.orderNo + '|' + i.detail;
    if (seen.has(key)) return;
    seen.add(key);
    console.log(`  - ${i.orderNo}: ${i.detail}`);
  });
});

if (csvOutDir) {
  fs.mkdirSync(csvOutDir, { recursive: true });
  const write = (name, header, rows) => {
    const esc = (v) => (/[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
    const body = [header.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
    fs.writeFileSync(path.join(csvOutDir, name), '﻿' + body, 'utf8');
    console.log(`  書き出し: ${path.join(csvOutDir, name)}`);
  };
  console.log('\n================ CSV 出力 ================');
  write('部門別集計.csv', ['部門', '注文数', '商品点数', '原価', '送料', '口数', '原価+送料'],
    result.segments.map((s) => [s.segment, s.orders, s.qty, s.cost, s.freight, s.packages, s.total]));
  write('部門別商品.csv', ['部門', 'SKU', '商品', '数量', '原価単価', '原価'],
    result.products.map((p) => [p.segment, p.sku, p.productName, p.qty, p.unitCost, p.unknown ? '' : p.cost]));
  write('受注明細.csv', ['注文番号', '部門', '取引先', '送付先', 'SKU', '商品', '数量', '原価単価', '原価', '数量の確度'],
    result.lines.map((l) => [l.orderNo, l.segment, l.partner, l.shipTo, l.sku, l.productName, l.qty, l.unitCost, l.cost, l.fixed]));
  write('送料明細.csv', ['注文番号', '部門', '取引先', '送付先', '出荷サイズ', '口数', '送料'],
    result.shipments.map((s) => [s.orderNo, s.segment, s.partner, s.shipTo, s.size, s.packages, s.freight]));
  write('要確認.csv', ['種別', '注文番号', '内容'],
    result.issues.map((i) => [i.kind, i.orderNo, i.detail]));
}
