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
env.loadSources(['Config.gs', 'Utils.gs', 'Catalog.gs', 'Aggregate.gs', 'Matrix.gs', 'Parser.gs']);

const args = process.argv.slice(2);
const optValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const csvOutDir = optValue('--csv');
const jsonOut = optValue('--json');
const ymOpt = optValue('--ym');

const consumed = new Set();
['--csv', '--json', '--ym'].forEach((name) => {
  const i = args.indexOf(name);
  if (i >= 0) { consumed.add(i); consumed.add(i + 1); }
});
const files = args.filter((a, i) => !consumed.has(i) && !a.startsWith('--'));

if (files.length < 2) {
  console.error('使い方: node tools/analyze.js <明細CSV> <送料CSV> [--csv 出力先] [--json 出力.json] [--ym 2026-09]');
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
const ym = ymOpt || extractYearMonth_(path.basename(detail.file)) || extractYearMonth_(path.basename(shipping.file));
if (!ym) {
  console.error('年月を判定できません。--ym 2026-09 のように指定してください');
  process.exit(1);
}
const matrix = buildMonthlyMatrix_(ym, result);

const num = (n) => (n === '' || n === null ? '' : Number(n).toLocaleString('ja-JP'));
function strWidth(s) {
  let n = 0;
  for (const ch of String(s)) n += /[\u3000-\u9FFF\uFF01-\uFF60\u30A0-\u30FF]/.test(ch) ? 2 : 1;
  return n;
}
const padLeft = (s, w) => ' '.repeat(Math.max(0, w - strWidth(s))) + s;
const padRight = (s, w) => s + ' '.repeat(Math.max(0, w - strWidth(s)));

// --- 部門別マトリクスを表示 ---
const cells = matrix.map((row) => row.map((v) => (typeof v === 'number' ? num(v) : String(v))));
const widths = [];
cells.forEach((row) => {
  if (row.slice(1).every((v) => v === '')) return;   // 注記など 1 列だけの行は幅計算から外す
  row.forEach((v, i) => { widths[i] = Math.max(widths[i] || 0, strWidth(v)); });
});

console.log('');
cells.forEach((row) => {
  const isText = row.slice(1).every((v) => v === '');
  if (isText) { console.log(row[0]); return; }
  console.log([padRight(row[0], widths[0])]
    .concat(row.slice(1).map((v, i) => padLeft(v, widths[i + 1])))
    .join('  '));
});

// --- 要確認 ---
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

if (jsonOut) {
  fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
  fs.writeFileSync(jsonOut, JSON.stringify({ months: [{ ym, title: toWareki_(ym), matrix }] }, null, 2), 'utf8');
  console.log(`\nJSON 出力: ${path.resolve(jsonOut)}`);
}

if (csvOutDir) {
  fs.mkdirSync(csvOutDir, { recursive: true });
  const esc = (v) => (/[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
  const write = (name, header, rows) => {
    const body = [header.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
    fs.writeFileSync(path.join(csvOutDir, name), '\uFEFF' + body, 'utf8');
    console.log(`  書き出し: ${path.join(csvOutDir, name)}`);
  };
  console.log('\n================ CSV 出力 ================');
  write(`${toWareki_(ym)}_部門別.csv`, matrix[3].map(String), matrix.slice(4));
  write('受注明細.csv', ['年月', '注文番号', '部門', '取引先', '送付先', 'SKU', '商品', '数量', '原価単価', '原価', '数量の確度'],
    result.lines.map((l) => [ym, l.orderNo, l.segment, l.partner, l.shipTo, l.sku, l.productName, l.qty, l.unitCost, l.cost, l.fixed]));
  write('送料明細.csv', ['年月', '注文番号', '部門', '取引先', '送付先', '出荷サイズ', '口数', '送料'],
    result.shipments.map((s) => [ym, s.orderNo, s.segment, s.partner, s.shipTo, s.size, s.packages, s.freight]));
  write('要確認.csv', ['年月', '種別', '注文番号', '内容'],
    result.issues.map((i) => [ym, i.kind, i.orderNo, i.detail]));
}
