/** ファイル -> 表（二次元配列） -> 列名を解決した行データ */

var TEXT_EXT  = /\.(csv|tsv|txt)$/i;
var EXCEL_EXT = /\.(xlsx|xls)$/i;

/**
 * ファイルを二次元配列にする。
 * CSV/TSV は文字コードを自動判定（UTF-8 -> 失敗したら Shift_JIS）。
 * Excel は Drive API でスプレッドシートに一時変換して読む。
 */
function fileToTable_(file) {
  var name = file.getName();

  if (EXCEL_EXT.test(name) || file.getMimeType() === MimeType.MICROSOFT_EXCEL) {
    return excelToTable_(file);
  }
  if (file.getMimeType() === MimeType.GOOGLE_SHEETS) {
    return SpreadsheetApp.openById(file.getId()).getSheets()[0].getDataRange().getValues();
  }
  if (!TEXT_EXT.test(name) && file.getMimeType() !== MimeType.CSV && file.getMimeType() !== MimeType.PLAIN_TEXT) {
    throw new Error('対応していないファイル形式です（CSV / TSV / Excel / スプレッドシートのみ）: ' + name);
  }

  var text = blobToText_(file.getBlob());
  var delimiter = /\.tsv$/i.test(name) || (text.indexOf('\t') >= 0 && text.indexOf(',') < 0) ? '\t' : ',';
  return Utilities.parseCsv(text, delimiter);
}

/** UTF-8 で読んで文字化けしていたら Shift_JIS で読み直す */
function blobToText_(blob) {
  var text = blob.getDataAsString('UTF-8');
  if (text.indexOf('�') >= 0) {
    try {
      text = blob.getDataAsString('Shift_JIS');
    } catch (e) {
      // Shift_JIS でも読めなければ UTF-8 のまま進める
    }
  }
  return text.replace(/^﻿/, '');
}

/** Excel を一時的に Google スプレッドシートへ変換して読む（Drive 詳細サービスが必要） */
function excelToTable_(file) {
  var copy = Drive.Files.copy(
    { name: 'tmp_' + file.getName(), mimeType: MimeType.GOOGLE_SHEETS },
    file.getId()
  );
  try {
    return SpreadsheetApp.openById(copy.id).getSheets()[0].getDataRange().getValues();
  } finally {
    try { Drive.Files.remove(copy.id); } catch (e) { /* 消せなくても処理は続ける */ }
  }
}

/**
 * ファイル名から対象年月を取り出す。
 * 「2026年9月」「202609」「2026_9」「2026-09」のほか、年が無い「10月」にも対応します。
 * 年が無い場合は取込時点の年を使い、その月が未来になるときは前年とみなします
 * （1 月に 12 月分を取り込むケース）。
 * @param {string} fileName
 * @param {Date=} now 判定の基準日。省略時は現在
 * @return {?string} 'yyyy-MM'、判定できなければ null
 */
function extractYearMonth_(fileName, now) {
  var s = normalizeText_(fileName);

  var m = s.match(/(20\d{2})\D{0,3}(1[0-2]|0[1-9]|[1-9])(?!\d)/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2);

  // 「10月」のように月だけのファイル名
  m = s.match(/(1[0-2]|[1-9])\s*月/);
  if (m) {
    var base = now || new Date();
    var month = parseInt(m[1], 10);
    var year = base.getFullYear();
    if (month > base.getMonth() + 1) year -= 1;
    return year + '-' + ('0' + month).slice(-2);
  }
  return null;
}

/** 送料ファイルの「出荷日」から対象年月を決める（いちばん多い年月を採る） */
function yearMonthFromShipDates_(rows) {
  var count = {};
  rows.forEach(function (r) {
    var d = toDate_(r.shipDate);
    if (!d) return;
    var ym = ym_(d);
    count[ym] = (count[ym] || 0) + 1;
  });

  var best = null;
  Object.keys(count).forEach(function (ym) {
    if (!best || count[ym] > count[best]) best = ym;
  });
  return best;
}

/** ヘッダ行を探す（上から 10 行以内で、2 つ以上の非空セルがある最初の行） */
function findHeaderRow_(table) {
  var limit = Math.min(table.length, 10);
  for (var i = 0; i < limit; i++) {
    var filled = table[i].filter(function (c) { return normalizeText_(c) !== ''; });
    if (filled.length >= 2) return i;
  }
  return 0;
}

/** FORMATS からフォーマットを特定する（必須ヘッダが全部そろうものを採用） */
function detectFormat_(headerRow) {
  var headers = headerRow.map(normalizeText_);
  for (var i = 0; i < FORMATS.length; i++) {
    var f = FORMATS[i];
    var ok = f.match.headers.every(function (candidates) {
      return candidates.some(function (c) { return headers.indexOf(normalizeText_(c)) >= 0; });
    });
    if (ok) return f;
  }
  return null;
}

/** 内部項目 -> 列番号 の対応表を作る */
function buildColumnIndex_(format, headerRow) {
  var headers = headerRow.map(normalizeText_);
  var idx = {};
  Object.keys(format.columns).forEach(function (key) {
    var found = -1;
    format.columns[key].some(function (alias) {
      var p = headers.indexOf(normalizeText_(alias));
      if (p >= 0) { found = p; return true; }
      return false;
    });
    if (found >= 0) idx[key] = found;
  });
  return idx;
}

/**
 * ファイルを読んで、列名を解決した行データにする。
 * @return {{kind, formatId, ym, rows, readCount}}
 */
function parseFile_(file) {
  var table = fileToTable_(file);
  if (!table.length) throw new Error('中身が空のファイルです');

  var hRow = findHeaderRow_(table);
  var format = detectFormat_(table[hRow]);
  if (!format) {
    throw new Error('フォーマットを判定できませんでした。Config.gs の FORMATS に列名を追加してください。ヘッダ: '
      + table[hRow].map(normalizeText_).join(' / '));
  }

  var idx = buildColumnIndex_(format, table[hRow]);
  var get = function (row, key) { return idx[key] === undefined ? '' : row[idx[key]]; };

  var rows = [];
  for (var r = hRow + 1; r < table.length; r++) {
    var row = table[r];
    if (!row || row.join('') === '') continue;
    if (normalizeText_(get(row, 'orderNo')) === '') continue;

    if (format.kind === 'ORDER') {
      rows.push({
        orderNo: normalizeText_(get(row, 'orderNo')),
        sku: normalizeText_(get(row, 'sku')),
        productName: normalizeText_(get(row, 'productName')),
        itemCount: get(row, 'itemCount'),
        shipTo: normalizeText_(get(row, 'shipTo')),
        orderer: normalizeText_(get(row, 'orderer')),
        size: normalizeText_(get(row, 'size')),
        col6: get(row, 'packages'),
        col7: get(row, 'amount')
      });
    } else {
      rows.push({
        orderNo: normalizeText_(get(row, 'orderNo')),
        orderer: normalizeText_(get(row, 'orderer')),
        shipTo: normalizeText_(get(row, 'shipTo')),
        size: normalizeText_(get(row, 'size')),
        col6: get(row, 'packages'),
        col7: get(row, 'amount')
      });
      rows[rows.length - 1].shipDate = get(row, 'shipDate');
    }
  }

  // 年月は「送料ファイルの出荷日」>「ファイル名」の順で決める
  var ym = null;
  if (format.kind === 'SHIPPING') ym = yearMonthFromShipDates_(rows);
  if (!ym) ym = extractYearMonth_(file.getName());

  return {
    kind: format.kind,
    formatId: format.id,
    quantityMode: format.quantityMode || 'ORDER',
    ym: ym,
    rows: rows,
    readCount: rows.length
  };
}
