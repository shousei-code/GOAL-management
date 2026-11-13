/** スプレッドシートの構造定義と読み書き */

var HEADERS = {};

HEADERS[SHEETS.MASTER] = [
  'SKU', '商品名', '種別', '原価(税別)', '備考'
];

HEADERS[SHEETS.RAW_ORDER] = [
  '年月', '注文番号', '品番', '商品名', '数量', '送付先名', '注文者名', '数量の種類',
  'ソースファイル', '取込日時', '行ハッシュ'
];

HEADERS[SHEETS.RAW_SHIP] = [
  '年月', '注文番号', '注文者名', '送付先名', '出荷サイズ', '6列目(原文)', '7列目(原文)',
  'ソースファイル', '取込日時', '行ハッシュ'
];

HEADERS[SHEETS.LINES] = [
  '年月', '注文番号', '部門', '取引先', '送付先', 'SKU', '商品', '数量', '原価単価', '原価', '数量の確度'
];

HEADERS[SHEETS.SHIPMENT] = [
  '年月', '注文番号', '部門', '取引先', '送付先', '出荷サイズ', '口数', '送料'
];

HEADERS[SHEETS.SEGMENT] = [
  '年月', '部門', '注文数', '商品点数', '原価', '送料', '口数', '原価+送料'
];

HEADERS[SHEETS.PRODUCT] = [
  '年月', '部門', 'SKU', '商品', '数量', '原価単価', '原価'
];

HEADERS[SHEETS.PARTNER] = [
  '年月', '部門', '取引先', '商品点数', '原価', '送料', '合計'
];

HEADERS[SHEETS.ISSUE] = [
  '年月', '種別', '注文番号', '内容'
];

HEADERS[SHEETS.LOG] = [
  '日時', 'ファイル名', '種別', '年月', '読込行数', '追加行数', '重複スキップ', '結果', 'メッセージ'
];

var SS_CACHE_ = null;
var SHEETS_READY_ = false;

function getSpreadsheet_() {
  if (SS_CACHE_) return SS_CACHE_;
  var id = CONFIG.SPREADSHEET_ID;
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('SPREADSHEET_ID が未設定で、バインドされたスプレッドシートもありません。');
  SS_CACHE_ = ss;
  return ss;
}

/** 必要なシートを全部用意する */
function ensureSheets_() {
  var ss = getSpreadsheet_();
  if (SHEETS_READY_) return ss;

  Object.keys(HEADERS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var header = HEADERS[name];
    var current = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
    if (current.join('\u0001') !== header.join('\u0001')) {
      sh.getRange(1, 1, 1, header.length).setValues([header]);
    }
    sh.getRange(1, 1, 1, header.length)
      .setFontWeight('bold').setBackground('#1e3a8a').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  });

  SHEETS_READY_ = true;
  return ss;
}

function getSheet_(name) {
  ensureSheets_();
  return getSpreadsheet_().getSheetByName(name);
}

/** シートの全データ行をオブジェクト配列で返す */
function readRows_(name) {
  var sh = getSheet_(name);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var header = HEADERS[name];
  return sh.getRange(2, 1, last - 1, header.length).getValues().map(function (row, i) {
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

function appendRows_(name, rows) {
  if (!rows.length) return;
  var sh = getSheet_(name);
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, HEADERS[name].length).setValues(rows);
}

/** ヘッダを残して中身を消し、新しい内容を書き込む */
function replaceRows_(name, rows) {
  var sh = getSheet_(name);
  var last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, HEADERS[name].length).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, HEADERS[name].length).setValues(rows);
}

function writeLog_(fileName, kind, ym, read, added, skipped, result, message) {
  appendRows_(SHEETS.LOG, [[
    nowStr_(), fileName, kind, ym || '', read, added, skipped, result, message || ''
  ]]);
}

/**
 * 商品マスタを用意する。
 * 既に入っている「原価(税別)」は上書きせず、新しい商品だけを追加します。
 * ここに原価を入れれば Catalog.gs の既定値より優先されます。
 */
function ensureMaster_() {
  var existing = {};
  readRows_(SHEETS.MASTER).forEach(function (r) {
    existing[normalizeText_(r['SKU'])] = true;
  });

  var add = [];
  var seen = {};
  PRODUCT_RULES.forEach(function (p) {
    if (p.type !== 'ITEM' || existing[p.sku] || seen[p.sku]) return;
    seen[p.sku] = true;
    add.push([p.sku, p.name, p.type, p.cost === COST_UNKNOWN ? '' : p.cost,
      p.cost === COST_UNKNOWN ? '原価が未登録です。入力してください' : '']);
  });
  appendRows_(SHEETS.MASTER, add);
}

/** 商品マスタに入力された原価を Catalog.gs のルールへ反映する（シートの値が優先） */
function applyMasterCosts_() {
  var bySku = {};
  readRows_(SHEETS.MASTER).forEach(function (r) {
    var sku = normalizeText_(r['SKU']);
    var raw = r['原価(税別)'];
    if (sku === '' || raw === '' || raw === null) return;
    bySku[sku] = toNumber_(raw);
  });

  PRODUCT_RULES.forEach(function (p) {
    if (bySku[p.sku] !== undefined) p.cost = bySku[p.sku];
  });
  return bySku;
}
