/** ファイル -> 表（二次元配列） -> 正規化済みレコード への変換 */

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
      // Shift_JIS で読めなければ UTF-8 のまま進める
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

/** ヘッダ行を探す（上から 10 行以内で、2 つ以上の非空セルがある最初の行） */
function findHeaderRow_(table) {
  var limit = Math.min(table.length, 10);
  for (var i = 0; i < limit; i++) {
    var filled = table[i].filter(function (c) { return normalizeText_(c) !== ''; });
    if (filled.length >= 2) return i;
  }
  return 0;
}

/** FORMATS からフォーマットを特定する */
function detectFormat_(headerRow, fileName) {
  var headers = headerRow.map(normalizeText_);

  for (var i = 0; i < FORMATS.length; i++) {
    var f = FORMATS[i];
    var groups = (f.match && f.match.headers) || [];
    if (!groups.length) continue;
    var ok = groups.every(function (candidates) {
      return candidates.some(function (c) { return headers.indexOf(normalizeText_(c)) >= 0; });
    });
    if (ok) return f;
  }

  for (var j = 0; j < FORMATS.length; j++) {
    var g = FORMATS[j];
    if (g.match && g.match.filename && g.match.filename.test(fileName)) return g;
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
 * ファイルを読んで、正規化済みレコードの配列にする。
 * 戻り値: { kind, formatId, records: [...], readCount }
 */
function parseFile_(file) {
  var table = fileToTable_(file);
  if (!table.length) throw new Error('中身が空のファイルです');

  var hRow = findHeaderRow_(table);
  var headerRow = table[hRow];
  var format = detectFormat_(headerRow, file.getName());
  if (!format) {
    throw new Error('フォーマットを判定できませんでした。Config.gs の FORMATS に列名を追加してください。ヘッダ: '
      + headerRow.map(normalizeText_).join(' / '));
  }

  var idx = buildColumnIndex_(format, headerRow);
  if (idx.sku === undefined && idx.name === undefined) {
    throw new Error('SKU / 商品名のどちらの列も見つかりません（' + format.id + '）');
  }
  if (idx.qty === undefined) {
    throw new Error('数量の列が見つかりません（' + format.id + '）');
  }

  var get = function (row, key) {
    return idx[key] === undefined ? '' : row[idx[key]];
  };

  var records = [];
  var read = 0;
  for (var r = hRow + 1; r < table.length; r++) {
    var row = table[r];
    if (!row || row.join('') === '') continue;

    var sku  = normalizeText_(get(row, 'sku'));
    var name = normalizeText_(get(row, 'name'));
    if (sku === '' && name === '') continue;

    read++;
    var qty = toNumber_(get(row, 'qty'));
    var unitPrice = toNumber_(get(row, 'unitPrice'));
    var amount = toNumber_(get(row, 'amount'));
    if (amount === 0 && unitPrice !== 0) amount = round_(unitPrice * qty);
    if (unitPrice === 0 && amount !== 0 && qty !== 0) unitPrice = round_(amount / qty);

    records.push({
      kind: format.kind,
      date: toDate_(get(row, 'date')),
      slipNo: normalizeText_(get(row, 'slipNo')),
      sku: sku || name,
      name: name || sku,
      qty: qty,
      unitPrice: unitPrice,
      amount: amount,
      freight: toNumber_(get(row, 'freight')),
      freightCharged: toNumber_(get(row, 'freightCharged')),
      fee: toNumber_(get(row, 'fee')),
      partner: normalizeText_(get(row, 'partner')),
      source: file.getName()
    });
  }

  return { kind: format.kind, formatId: format.id, records: records, readCount: read };
}
