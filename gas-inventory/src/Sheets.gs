/** スプレッドシートの構造定義と読み書き */

var HEADERS = {};

HEADERS[SHEETS.MASTER] = [
  'SKU', '商品名', '標準原価', '標準売価', 'メモ'
];

HEADERS[SHEETS.PURCHASE] = [
  '日付', '伝票番号', 'SKU', '商品名', '数量', '仕入単価', '仕入金額',
  '送料', '手数料・諸掛', '取得原価合計', '取得単価', '仕入先',
  'ソースファイル', '取込日時', '行ハッシュ'
];

HEADERS[SHEETS.SHIPMENT] = [
  '日付', '注文番号', 'SKU', '商品名', '数量', '販売単価', '売上金額',
  '送料(実費)', '送料(顧客負担)', '手数料', '販売チャネル',
  '原価単価', '売上原価', '粗利',
  'ソースファイル', '取込日時', '行ハッシュ'
];

HEADERS[SHEETS.STOCK] = [
  'SKU', '商品名', '仕入数量', '出荷数量', '理論在庫', '実地棚卸', '差異',
  '評価単価', '在庫評価額', '最終更新'
];

HEADERS[SHEETS.MONTHLY] = [
  '年月', '売上高', '売上原価', '粗利', '粗利率',
  '仕入高', '仕入送料', '出荷送料(実費)', '送料収入', '手数料',
  '出荷数量', '期末在庫数量', '期末在庫評価額'
];

HEADERS[SHEETS.LOG] = [
  '日時', 'ファイル名', '種別', '読込行数', '追加行数', '重複スキップ', '結果', 'メッセージ'
];

var SS_CACHE_ = null;
var SHEETS_READY_ = false;

function getSpreadsheet_() {
  if (SS_CACHE_) return SS_CACHE_;
  var id = CONFIG.SPREADSHEET_ID;
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('SPREADSHEET_ID が未設定で、バインドされたスプレッドシートもありません。');
  }
  SS_CACHE_ = ss;
  return ss;
}

/** 必要なシートを全部用意する（初回セットアップ兼・毎回の保険） */
function ensureSheets_() {
  var ss = getSpreadsheet_();
  if (SHEETS_READY_) return ss;   // 1 回の実行で 1 度だけ検証すれば十分
  Object.keys(HEADERS).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
    }
    var header = HEADERS[name];
    var current = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
    if (current.join('\u0001') !== header.join('\u0001')) {
      sh.getRange(1, 1, 1, header.length).setValues([header]);
    }
    sh.getRange(1, 1, 1, header.length)
      .setFontWeight('bold')
      .setBackground('#1e3a8a')
      .setFontColor('#ffffff');
    sh.setFrozenRows(1);
  });
  SHEETS_READY_ = true;
  return ss;
}

function getSheet_(name) {
  var ss = ensureSheets_();
  return ss.getSheetByName(name);
}

/** シートの全データ行をオブジェクト配列で返す */
function readRows_(name) {
  var sh = getSheet_(name);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var header = HEADERS[name];
  var values = sh.getRange(2, 1, last - 1, header.length).getValues();
  return values.map(function (row, i) {
    var o = { _row: i + 2 };
    header.forEach(function (h, c) { o[h] = row[c]; });
    return o;
  });
}

/** 既存の行ハッシュの集合（重複取込の判定用） */
function existingHashes_(name) {
  var sh = getSheet_(name);
  var last = sh.getLastRow();
  var set = {};
  if (last < 2) return set;
  var col = HEADERS[name].indexOf('行ハッシュ') + 1;
  if (col === 0) return set;
  sh.getRange(2, col, last - 1, 1).getValues().forEach(function (r) {
    if (r[0]) set[r[0]] = true;
  });
  return set;
}

/** 二次元配列をまとめて追記する */
function appendRows_(name, rows) {
  if (!rows.length) return;
  var sh = getSheet_(name);
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, HEADERS[name].length).setValues(rows);
}

/** シートの中身（ヘッダ以外）を消す */
function clearBody_(name) {
  var sh = getSheet_(name);
  var last = sh.getLastRow();
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, HEADERS[name].length).clearContent();
  }
  return sh;
}

function writeLog_(fileName, kind, read, added, skipped, result, message) {
  appendRows_(SHEETS.LOG, [[
    nowStr_(), fileName, kind, read, added, skipped, result, message || ''
  ]]);
}
