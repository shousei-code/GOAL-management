/**
 * GAS を使わずにロジックだけを検証するテスト。
 *   node test/run_tests.js
 *
 * Apps Script のグローバル（Utilities / PropertiesService など）を最小限だけ模倣して、
 * src/*.gs をそのまま読み込んでいます。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

// ---- Apps Script の最小スタブ ----------------------------------------------
const SCRIPT_PROPERTIES = {};

global.PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k) => (k in SCRIPT_PROPERTIES ? SCRIPT_PROPERTIES[k] : null)
  })
};

global.MimeType = {
  CSV: 'text/csv',
  PLAIN_TEXT: 'text/plain',
  GOOGLE_SHEETS: 'application/vnd.google-apps.spreadsheet',
  MICROSOFT_EXCEL: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

global.Utilities = {
  DigestAlgorithm: { MD5: 'MD5' },
  Charset: { UTF_8: 'UTF-8' },
  computeDigest(_alg, value) {
    const buf = crypto.createHash('md5').update(value, 'utf8').digest();
    return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
  },
  formatDate(date, _tz, fmt) {
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return fmt
      .replace('yyyy', date.getFullYear())
      .replace('MM', p(date.getMonth() + 1))
      .replace('dd', p(date.getDate()))
      .replace('HH', p(date.getHours()))
      .replace('mm', p(date.getMinutes()))
      .replace('ss', p(date.getSeconds()));
  },
  parseCsv(text, delimiter = ',') {
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"') quoted = true;
      else if (c === delimiter) { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else if (c !== '\r') field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }
};

// ---- src の読み込み ---------------------------------------------------------
['Config.gs', 'Utils.gs', 'Parser.gs', 'Intake.gs', 'Costing.gs'].forEach((f) => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  vm.runInThisContext(code, { filename: f });
});

// ---- 簡易テストランナー -----------------------------------------------------
let pass = 0, fail = 0;

function check(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}\n       expected ${e}\n       actual   ${a}`); }
}

function section(name) { console.log(`\n# ${name}`); }

// ---- 1. 値の正規化 ----------------------------------------------------------
section('値の正規化');
check('全角を半角に', normalizeText_('ＡＢＣ　１２３'), 'ABC 123');
check('¥とカンマ付き金額', toNumber_('¥1,234'), 1234);
check('円つき', toNumber_('1,234円'), 1234);
check('カッコはマイナス', toNumber_('(500)'), -500);
check('空欄は0', toNumber_(''), 0);
check('和暦でないスラッシュ日付', ymd_(toDate_('2026/3/5')), '2026-03-05');
check('ハイフン日付', ymd_(toDate_('2026-03-05')), '2026-03-05');
check('詰め日付', ymd_(toDate_('20260305')), '2026-03-05');
check('日本語日付', ymd_(toDate_('2026年3月5日')), '2026-03-05');
check('不正な日付はnull', toDate_('---'), null);

// ---- 2. フォーマット判定と列マッピング --------------------------------------
section('フォーマット判定');
check('出荷CSVを判定',
  detectFormat_(['出荷日', '注文番号', 'SKU', '数量', '単価', '送料'], 'x.csv').kind, 'SHIPMENT');
check('仕入CSVを判定',
  detectFormat_(['仕入日', '伝票番号', '商品コード', '数量', '仕入単価'], 'y.csv').kind, 'PURCHASE');
check('ヘッダが無ければファイル名で判定',
  detectFormat_(['A', 'B'], '2026-10_仕入一覧.csv').kind, 'PURCHASE');
check('どちらでもなければ null', detectFormat_(['A', 'B'], 'memo.csv'), null);

// ---- 3. CSV 取込（ファイルをスタブ） ----------------------------------------
section('CSV 取込');
const fakeFile = (name, text) => ({
  getName: () => name,
  getMimeType: () => 'text/csv',
  getBlob: () => ({ getDataAsString: () => text })
});

const shipmentCsv = [
  '出荷日,注文番号,SKU,商品名,数量,単価,売上金額,送料,手数料',
  '2026/01/10,ORD-1,A-001,シャンプー,4,2000,8000,500,800',
  '2026/02/10,ORD-2,A-001,シャンプー,5,2000,10000,500,1000',
  ''
].join('\n');

const parsedShip = parseFile_(fakeFile('出荷_2026.csv', shipmentCsv));
check('種別', parsedShip.kind, 'SHIPMENT');
check('読込行数', parsedShip.readCount, 2);
check('1行目のSKU', parsedShip.records[0].sku, 'A-001');
check('1行目の金額', parsedShip.records[0].amount, 8000);
check('1行目の送料', parsedShip.records[0].freight, 500);

const purchaseCsv = [
  '仕入日,伝票番号,商品コード,商品名,数量,仕入単価,仕入金額,送料',
  '2026/01/05,PO-1,A-001,シャンプー,10,1000,10000,0',
  '2026/02/05,PO-2,A-001,シャンプー,10,1400,14000,0',
  ''
].join('\n');
const parsedBuy = parseFile_(fakeFile('仕入_2026.csv', purchaseCsv));
check('仕入の種別', parsedBuy.kind, 'PURCHASE');
check('単価から金額を補完', parsedBuy.records[0].amount, 10000);

// 金額列が無くても単価×数量で補完できる
const noAmount = parseFile_(fakeFile('仕入_x.csv',
  '仕入日,商品コード,数量,仕入単価\n2026/01/05,B-001,3,150\n'));
check('金額列なしでも金額を算出', noAmount.records[0].amount, 450);

// ---- 4. 伝票単位の送料按分 --------------------------------------------------
section('送料の按分');
const rows = [
  { slipNo: 'PO-9', amount: 7000, freight: 1000 },
  { slipNo: 'PO-9', amount: 3000, freight: 1000 }
];
allocateFreight_(rows, 'freight');
check('金額比で按分', [rows[0].freight, rows[1].freight], [700, 300]);
check('合計は元の送料と一致', rows[0].freight + rows[1].freight, 1000);

const perLine = [
  { slipNo: 'PO-8', amount: 7000, freight: 600 },
  { slipNo: 'PO-8', amount: 3000, freight: 400 }
];
allocateFreight_(perLine, 'freight');
check('行ごとに違う送料はそのまま', [perLine[0].freight, perLine[1].freight], [600, 400]);

// ---- 5. 原価計算 ------------------------------------------------------------
section('原価計算');
const purchases = [
  { _row: 2, '日付': new Date(2026, 0, 5), 'SKU': 'A-001', '数量': 10, '取得原価合計': 10000, '取得単価': 1000 },
  { _row: 3, '日付': new Date(2026, 1, 5), 'SKU': 'A-001', '数量': 10, '取得原価合計': 14000, '取得単価': 1400 }
];
const shipments = [
  { _row: 2, '日付': new Date(2026, 0, 10), 'SKU': 'A-001', '数量': 4, '売上金額': 8000, '送料(実費)': 500, '送料(顧客負担)': 0, '手数料': 800 },
  { _row: 3, '日付': new Date(2026, 1, 10), 'SKU': 'A-001', '数量': 5, '売上金額': 10000, '送料(実費)': 500, '送料(顧客負担)': 0, '手数料': 1000 }
];

const mv = computeCosts_(purchases, shipments, {}, 'MOVING_AVERAGE');
check('移動平均：1回目の原価単価', mv.updates[2][0], 1000);
check('移動平均：1回目の売上原価', mv.updates[2][1], 4000);
check('移動平均：1回目の粗利', mv.updates[2][2], 2700);
check('移動平均：2回目の原価単価(=1250)', mv.updates[3][0], 1250);
check('移動平均：2回目の売上原価', mv.updates[3][1], 6250);
check('移動平均：残在庫数', mv.state['A-001'].inQty - mv.state['A-001'].outQty, 11);
check('移動平均：残在庫金額', mv.state['A-001'].value, 13750);

const lp = computeCosts_(purchases, shipments, {}, 'LAST_PURCHASE');
check('最終仕入：1回目', lp.updates[2][1], 4000);
check('最終仕入：2回目', lp.updates[3][1], 7000);

const pa = computeCosts_(purchases, shipments, {}, 'PERIOD_AVERAGE');
check('総平均：単価は1200', pa.periodAvg['A-001'], 1200);
check('総平均：1回目', pa.updates[2][1], 4800);
check('総平均：2回目', pa.updates[3][1], 6000);

// 仕入より先に出荷が来た場合は商品マスタの標準原価を使う
const orphan = computeCosts_([], [shipments[0]], { 'A-001': { '標準原価': 900 } }, 'MOVING_AVERAGE');
check('仕入未登録なら標準原価', orphan.updates[2][1], 3600);

// ---- 6. 重複取込の防止 ------------------------------------------------------
section('重複取込の防止');
const known = {};
global.existingHashes_ = () => known;   // シートの代わり
global.nowStr_ = () => '2026-10-26 00:00:00';

const first = buildRows_({ kind: 'SHIPMENT', records: parsedShip.records.slice() });
check('初回は2行追加', first.rows.length, 2);
first.rows.forEach((r) => { known[r[r.length - 1]] = true; });

const again = buildRows_({ kind: 'SHIPMENT', records: parsedShip.records.slice() });
check('同じファイルを再取込しても0行', again.rows.length, 0);
check('スキップ件数', again.skipped, 2);

// 同一内容が 1 ファイル内に 2 行ある場合は別物として扱う
const twice = { kind: 'SHIPMENT', records: [
  { kind: 'SHIPMENT', date: new Date(2026, 2, 1), slipNo: 'ORD-9', sku: 'C-1', name: 'C', qty: 1, unitPrice: 100, amount: 100, freight: 0, freightCharged: 0, fee: 0, partner: '', source: 'f.csv' },
  { kind: 'SHIPMENT', date: new Date(2026, 2, 1), slipNo: 'ORD-9', sku: 'C-1', name: 'C', qty: 1, unitPrice: 100, amount: 100, freight: 0, freightCharged: 0, fee: 0, partner: '', source: 'f.csv' }
] };
check('同一内容の2行は両方残る', buildRows_(twice).rows.length, 2);

// ---- 結果 -------------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
