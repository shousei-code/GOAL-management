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

if (files.length < 1) {
  console.error('使い方: node tools/analyze.js <ファイル...> [--csv 出力先] [--json 出力.json] [--ym 2026-09]');
  console.error('  明細 / 送料 はヘッダで自動判定します。複数月ぶんをまとめて渡せます（.xlsx も可）。');
  process.exit(1);
}

/** .xlsx は Python 経由で読み込む（openpyxl） */
function readXlsxTable(file) {
  const script = `
import sys, csv, warnings
warnings.filterwarnings('ignore')
import openpyxl
wb = openpyxl.load_workbook(sys.argv[1], data_only=True, read_only=True)
ws = wb[wb.sheetnames[0]]
w = csv.writer(sys.stdout)
for row in ws.iter_rows(values_only=True):
    if not any(c is not None and str(c).strip() != '' for c in row):
        continue   # Excel が持っている空行を捨てる
    w.writerow(['' if c is None else c for c in row])
`;
  const out = require('child_process')
    .execFileSync('python3', ['-I', '-c', script, file], { maxBuffer: 64 * 1024 * 1024 })
    .toString('utf8');
  return Utilities.parseCsv(out);
}

/** ヘッダを見て明細／送料を判定し、列位置を解決する */
function classifyFile(file) {
  const table = /\.xlsx?$/i.test(file)
    ? readXlsxTable(file)
    : Utilities.parseCsv(env.readCsvText(file));

  const hRow = findHeaderRow_(table);
  const header = table[hRow].map((h) => normalizeText_(h));
  const col = (...names) => {
    for (const n of names) {
      const i = header.indexOf(normalizeText_(n));
      if (i >= 0) return i;
    }
    return -1;
  };
  const body = table.slice(hRow + 1).filter((r) => r.join('') !== '');
  const nameCol = col('品名（明細）', '品名(明細)', '商品名', '品名');
  const lineQtyCol = col('数量（明細）', '数量(明細)');

  // 品名の列があれば受注明細。無ければ送料
  if (nameCol >= 0) {
    const c = {
      orderNo: col('注文番号', '受注番号'), sku: col('品番（明細）', '品番(明細)', '品番', 'SKU'),
      productName: nameCol,
      itemCount: lineQtyCol >= 0 ? lineQtyCol : col('商品点数', '点数', '数量'),
      shipTo: col('送付先名', 'お届け先'),
      orderer: col('注文者名', 'ご依頼主'), size: col('出荷サイズ', 'WMS登録サイズ'),
      packages: col('出荷個口数', '請求個口数', '出荷個口', '個口数'),
      amount: col('請求金額(税抜)', '請求金額（税抜）', '請求金額')
    };
    const at = (r, k) => (c[k] >= 0 ? r[c[k]] : '');
    const ym = ymOpt || extractYearMonth_(path.basename(file));
    if (!ym) throw new Error(`年月を判定できません。--ym 2026-10 のように指定してください: ${file}`);
    return {
      kind: 'DETAIL', file, ym,
      quantityMode: lineQtyCol >= 0 ? 'LINE' : 'ORDER',
      rows: body.filter((r) => normalizeText_(at(r, 'orderNo')) !== '').map((r) => ({
        orderNo: at(r, 'orderNo'), sku: at(r, 'sku'), productName: at(r, 'productName'),
        itemCount: at(r, 'itemCount'), shipTo: at(r, 'shipTo'), orderer: at(r, 'orderer'),
        size: at(r, 'size'), col6: at(r, 'packages'), col7: at(r, 'amount')
      }))
    };
  }

  const c = {
    orderNo: col('注文番号', '受注番号'), orderer: col('注文者名', 'ご依頼主'),
    shipTo: col('送付先名', 'お届け先'), size: col('出荷サイズ', 'WMS登録サイズ'),
    packages: col('出荷個口数', '請求個口数', '出荷個口', '個口数'),
    amount: col('請求金額(税抜)', '請求金額（税抜）', '請求金額'),
    shipDate: col('出荷日', '発送日')
  };
  const at = (r, k) => (c[k] >= 0 ? r[c[k]] : '');
  const rows = body.filter((r) => normalizeText_(at(r, 'orderNo')) !== '').map((r) => ({
    orderNo: at(r, 'orderNo'), orderer: at(r, 'orderer'), shipTo: at(r, 'shipTo'),
    size: at(r, 'size'), col6: at(r, 'packages'), col7: at(r, 'amount'),
    shipDate: at(r, 'shipDate')
  }));

  // 送料ファイルは出荷日から年月を決める（ファイル名に年が無くても正しく分かる）
  const ym = ymOpt || yearMonthFromShipDates_(rows) || extractYearMonth_(path.basename(file));
  if (!ym) throw new Error(`年月を判定できません。--ym 2026-10 のように指定してください: ${file}`);
  return { kind: 'SHIPPING', file, ym, rows };
}

// --- ファイルを年月ごとに仕分ける ---
const months = {};
files.forEach((f) => {
  const parsed = classifyFile(f);
  if (!months[parsed.ym]) months[parsed.ym] = { detail: [], ship: [], mode: 'ORDER' };
  if (parsed.quantityMode === 'LINE') months[parsed.ym].mode = 'LINE';
  if (parsed.kind === 'DETAIL') {
    months[parsed.ym].detail = months[parsed.ym].detail.concat(parsed.rows);
    // 受注明細に送料が入っている月は、そこからも送料を拾う（注文ごとに 1 件）
    const seen = {};
    parsed.rows.forEach((r) => {
      if (toNumber_(r.col7) <= 0 && toNumber_(r.col6) <= 0) return;
      if (seen[r.orderNo]) return;
      seen[r.orderNo] = true;
      months[parsed.ym].ship.push(r);
    });
  } else {
    months[parsed.ym].ship = months[parsed.ym].ship.concat(parsed.rows);
  }
  const modeLabel = parsed.quantityMode === 'LINE' ? ' / 明細ごとの数量あり' : '';
  console.log(`読み込み: ${path.basename(f)}  ->  ${parsed.ym} / ${parsed.kind} / ${parsed.rows.length} 行${modeLabel}`);
});

const num = (n) => (n === '' || n === null ? '' : Number(n).toLocaleString('ja-JP'));
function strWidth(s) {
  let n = 0;
  for (const ch of String(s)) n += /[\u3000-\u9FFF\uFF01-\uFF60\u30A0-\u30FF]/.test(ch) ? 2 : 1;
  return n;
}
const padLeft = (s, w) => ' '.repeat(Math.max(0, w - strWidth(s))) + s;
const padRight = (s, w) => s + ' '.repeat(Math.max(0, w - strWidth(s)));

function printMatrix(matrix) {
  const cells = matrix.map((row) => row.map((v) => (typeof v === 'number' ? num(v) : String(v))));
  const widths = [];
  cells.forEach((row) => {
    if (row.slice(1).every((v) => v === '')) return;
    row.forEach((v, i) => { widths[i] = Math.max(widths[i] || 0, strWidth(v)); });
  });
  console.log('');
  cells.forEach((row) => {
    if (row.slice(1).every((v) => v === '')) { console.log(row[0]); return; }
    console.log([padRight(row[0], widths[0])]
      .concat(row.slice(1).map((v, i) => padLeft(v, widths[i + 1]))).join('  '));
  });
}

const output = [];
Object.keys(months).sort().forEach((ym) => {
  const result = aggregate_(months[ym].detail, months[ym].ship, months[ym].mode);
  const matrix = buildMonthlyMatrix_(ym, result);
  output.push({ ym, title: toWareki_(ym), matrix, result });

  printMatrix(matrix);

  console.log(`\n================ ${toWareki_(ym)} 要確認 ================`);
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
});

if (jsonOut) {
  fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
  fs.writeFileSync(jsonOut, JSON.stringify({
    months: output.map((m) => ({ ym: m.ym, title: m.title, matrix: m.matrix }))
  }, null, 2), 'utf8');
  console.log(`\nJSON 出力: ${path.resolve(jsonOut)}`);
}

if (csvOutDir) {
  fs.mkdirSync(csvOutDir, { recursive: true });
  const esc = (v) => (/[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
  const write = (name, header, rows) => {
    const bodyText = [header.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
    fs.writeFileSync(path.join(csvOutDir, name), '\uFEFF' + bodyText, 'utf8');
    console.log(`  書き出し: ${path.join(csvOutDir, name)}`);
  };
  console.log('\n================ CSV 出力 ================');
  output.forEach((m) => {
    // タブにそのまま貼れるよう、見出しから注記まで全行を書き出す
    write(`${m.title}_部門別.csv`, m.matrix[0].map(String), m.matrix.slice(1));
    write(`${m.title}_受注明細.csv`,
      ['年月', '注文番号', '部門', '取引先', '送付先', 'SKU', '商品', '数量', '原価単価', '原価', '数量の確度'],
      m.result.lines.map((l) => [m.ym, l.orderNo, l.segment, l.partner, l.shipTo, l.sku,
        l.productName, l.qty, l.unitCost, l.cost, l.fixed]));
    write(`${m.title}_要確認.csv`, ['年月', '種別', '注文番号', '内容'],
      m.result.issues.map((i) => [m.ym, i.kind, i.orderNo, i.detail]));
  });
}
