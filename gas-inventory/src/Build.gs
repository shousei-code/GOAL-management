/** RAW シート -> 集計シート の作り直し */

/**
 * 取り込み済みの RAW データから、部門別・商品別・取引先別の集計を作り直す。
 * 月をまたいで蓄積されるので、年月ごとに分けて計算します。
 */
function rebuildAll() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('他の処理が実行中です');
  try {
    ensureSheets_();
    ensureMaster_();
    applyMasterCosts_();   // 商品マスタに入力された原価を優先する

    var orderRows = readRows_(SHEETS.RAW_ORDER);
    var shipRows = readRows_(SHEETS.RAW_SHIP);

    var months = {};
    var touch = function (ym) {
      if (!months[ym]) months[ym] = { order: [], ship: [], mode: 'ORDER' };
      return months[ym];
    };

    orderRows.forEach(function (r) {
      var ym = normalizeText_(r['年月']);
      if (!ym) return;
      var m = touch(ym);
      m.order.push({
        orderNo: r['注文番号'], sku: r['品番'], productName: r['商品名'],
        itemCount: r['数量'], shipTo: r['送付先名'], orderer: r['注文者名']
      });
      // 明細ごとの数量が入っている月は推定しない（混在していれば明細優先）
      if (normalizeText_(r['数量の種類']) === 'LINE') m.mode = 'LINE';
    });
    shipRows.forEach(function (r) {
      var ym = normalizeText_(r['年月']);
      if (!ym) return;
      touch(ym).ship.push({
        orderNo: r['注文番号'], orderer: r['注文者名'], shipTo: r['送付先名'],
        size: r['出荷サイズ'], col6: r['6列目(原文)'], col7: r['7列目(原文)']
      });
    });

    var out = { lines: [], shipments: [], segments: [], products: [], partners: [], issues: [] };

    Object.keys(months).sort().forEach(function (ym) {
      var m = months[ym];
      var r = aggregate_(m.order, m.ship, m.mode);

      writeMonthlySheet_(ym, r);   // 「令和8年9月」のような月タブを作る／更新する

      r.lines.forEach(function (l) {
        out.lines.push([ym, l.orderNo, l.segment, l.partner, l.shipTo, l.sku, l.productName,
          l.qty, l.unitCost, l.cost, l.fixed]);
      });
      r.shipments.forEach(function (s) {
        out.shipments.push([ym, s.orderNo, s.segment, s.partner, s.shipTo, s.size, s.packages, s.freight]);
      });
      r.segments.forEach(function (s) {
        out.segments.push([ym, s.segment, s.orders, s.qty, s.cost, s.freight, s.packages, s.total]);
      });
      r.products.forEach(function (p) {
        out.products.push([ym, p.segment, p.sku, p.productName, p.qty, p.unitCost, p.unknown ? '' : p.cost]);
      });
      r.partners.forEach(function (p) {
        out.partners.push([ym, p.segment, p.partner, p.qty, p.cost, p.freight, round_(p.cost + p.freight)]);
      });
      r.issues.forEach(function (i) {
        out.issues.push([ym, i.kind, i.orderNo, i.detail]);
      });
    });

    replaceRows_(SHEETS.LINES, out.lines);
    replaceRows_(SHEETS.SHIPMENT, out.shipments);
    replaceRows_(SHEETS.SEGMENT, out.segments);
    replaceRows_(SHEETS.PRODUCT, out.products);
    replaceRows_(SHEETS.PARTNER, out.partners);
    replaceRows_(SHEETS.ISSUE, out.issues);
    formatOutputSheets_(out);

    return {
      months: Object.keys(months).length,
      lines: out.lines.length,
      issues: out.issues.length
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 月ごとのタブ（例「令和8年9月」）を作り直す。
 * 部門を列にした、会計の部門別 PL 総括表と同じ並びの表を書き込みます。
 */
function writeMonthlySheet_(ym, result) {
  var ss = getSpreadsheet_();
  var name = toWareki_(ym);
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.setTabColor('#2563eb');
  }

  var matrix = buildMonthlyMatrix_(ym, result);
  sh.clear();
  sh.getRange(1, 1, matrix.length, matrix[0].length).setValues(matrix);

  var deptCount = DEPARTMENTS.length;
  var headerRow = 4;   // 1:タイトル 2:作成日時 3:空行 4:部門名

  sh.getRange(1, 1).setFontSize(14).setFontWeight('bold');
  sh.getRange(headerRow, 1, 1, deptCount + 2)
    .setFontWeight('bold').setBackground('#1e3a8a').setFontColor('#ffffff')
    .setHorizontalAlignment('center');
  sh.getRange(headerRow + 1, 1, matrix.length - headerRow, deptCount + 2)
    .setNumberFormat('#,##0;[Red](#,##0);"-"');
  sh.getRange(1, 1, matrix.length, 1).setNumberFormat('@');   // 項目名は文字列のまま

  // 見出し行（▼ で始まる行）と合計行を強調する
  matrix.forEach(function (row, i) {
    var label = String(row[0]);
    if (label.indexOf('▼') === 0) {
      sh.getRange(i + 1, 1, 1, deptCount + 2).setFontWeight('bold').setBackground('#dbeafe');
    } else if (label === '原価 計' || label === '原価＋送料' || label === '数量 計') {
      sh.getRange(i + 1, 1, 1, deptCount + 2).setFontWeight('bold').setBackground('#f1f5f9');
    }
  });

  sh.setFrozenRows(headerRow);
  sh.setFrozenColumns(1);
  sh.setColumnWidth(1, 300);
  for (var c = 2; c <= deptCount + 2; c++) sh.setColumnWidth(c, 105);
  return name;
}

/** 金額列に通貨書式をあてる（読みやすさのためだけの処理） */
function formatOutputSheets_(out) {
  var apply = function (name, rows, firstCol, numCols) {
    if (!rows.length) return;
    getSheet_(name).getRange(2, firstCol, rows.length, numCols).setNumberFormat('#,##0');
  };
  apply(SHEETS.SEGMENT, out.segments, 5, 4);    // 原価 / 送料 / 口数 / 原価+送料
  apply(SHEETS.PARTNER, out.partners, 5, 3);    // 原価 / 送料 / 合計
  apply(SHEETS.PRODUCT, out.products, 6, 2);    // 原価単価 / 原価
  apply(SHEETS.LINES, out.lines, 9, 2);         // 原価単価 / 原価
  apply(SHEETS.SHIPMENT, out.shipments, 8, 1);  // 送料
}

/**
 * 税理士さんへ渡す用に、部門別集計シートを PDF にして Drive に保存する。
 * @return {string} 作成した PDF の URL
 */
function exportSegmentPdf(ym) {
  var ss = getSpreadsheet_();
  var sh = (ym && ss.getSheetByName(toWareki_(ym))) || ss.getSheetByName(SHEETS.SEGMENT);
  var url = ss.getUrl().replace(/\/edit.*$/, '')
    + '/export?format=pdf&portrait=false&fitw=true&gid=' + sh.getSheetId();

  var res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
  var blob = res.getBlob().setName('部門別原価_' + ymd_(new Date()) + '.pdf');

  var parent = getIntakeFolder_().getParents();
  var folder = parent.hasNext() ? resolveFolder_('', parent.next(), '税理士提出') : DriveApp.getRootFolder();
  return folder.createFile(blob).getUrl();
}
