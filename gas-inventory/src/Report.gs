/** 税理士提出用の月次集計 */

/**
 * 月次集計シートを作り直す。
 * 期末在庫は「その月末時点の理論在庫」を、原価計算の方法に沿って評価した金額。
 */
function rebuildMonthly_() {
  var purchases = readRows_(SHEETS.PURCHASE);
  var shipments = readRows_(SHEETS.SHIPMENT);

  var months = {};
  var touch = function (ym) {
    if (!months[ym]) {
      months[ym] = {
        sales: 0, cogs: 0, purchase: 0, inFreight: 0,
        outFreight: 0, freightIncome: 0, fee: 0, outQty: 0,
        inQty: 0, inValue: 0, outValue: 0
      };
    }
    return months[ym];
  };

  purchases.forEach(function (p) {
    var ym = ym_(toDate_(p['日付']));
    if (!ym) return;
    var m = touch(ym);
    m.purchase += toNumber_(p['仕入金額']);
    m.inFreight += toNumber_(p['送料']);
    m.inQty += toNumber_(p['数量']);
    m.inValue += toNumber_(p['取得原価合計']);
  });

  shipments.forEach(function (s) {
    var ym = ym_(toDate_(s['日付']));
    if (!ym) return;
    var m = touch(ym);
    m.sales += toNumber_(s['売上金額']);
    m.cogs += toNumber_(s['売上原価']);
    m.outFreight += toNumber_(s['送料(実費)']);
    m.freightIncome += toNumber_(s['送料(顧客負担)']);
    m.fee += toNumber_(s['手数料']);
    m.outQty += toNumber_(s['数量']);
    m.outValue += toNumber_(s['売上原価']);
  });

  var keys = Object.keys(months).sort();
  var stockQty = 0;
  var stockValue = 0;

  var rows = keys.map(function (ym) {
    var m = months[ym];
    stockQty = round_(stockQty + m.inQty - m.outQty, 4);
    stockValue = round_(stockValue + m.inValue - m.outValue);

    var gross = round_(m.sales + m.freightIncome - m.cogs - m.outFreight - m.fee);
    var rate = m.sales ? round_(gross / m.sales, 4) : '';

    return [
      ym,
      round_(m.sales), round_(m.cogs), gross, rate,
      round_(m.purchase), round_(m.inFreight), round_(m.outFreight),
      round_(m.freightIncome), round_(m.fee),
      round_(m.outQty, 4), stockQty, stockValue
    ];
  });

  var sh = clearBody_(SHEETS.MONTHLY);
  if (rows.length) {
    sh.getRange(2, 1, rows.length, HEADERS[SHEETS.MONTHLY].length).setValues(rows);
    sh.getRange(2, 5, rows.length, 1).setNumberFormat('0.0%');
    sh.getRange(2, 2, rows.length, 3).setNumberFormat('#,##0');
    sh.getRange(2, 6, rows.length, 5).setNumberFormat('#,##0');
    sh.getRange(2, 13, rows.length, 1).setNumberFormat('#,##0');
  }
  return rows.length;
}

/**
 * 税理士へ渡す用に、指定した期間の月次集計を 1 枚の PDF にして Drive に保存する。
 * from / to は 'yyyy-MM' 形式。省略すると全期間。
 */
function exportMonthlyPdf(from, to) {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(SHEETS.MONTHLY);
  var url = ss.getUrl().replace(/\/edit.*$/, '')
    + '/export?format=pdf&portrait=false&fitw=true&gid=' + sh.getSheetId();

  var token = ScriptApp.getOAuthToken();
  var res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + token } });
  var label = (from || '全期間') + (to ? '_' + to : '');
  var blob = res.getBlob().setName('月次集計_' + label + '_' + ymd_(new Date()) + '.pdf');

  var folder = CONFIG.INTAKE_FOLDER_ID
    ? resolveFolder_('', getIntakeFolder_().getParents().next(), '税理士提出')
    : DriveApp.getRootFolder();
  var file = folder.createFile(blob);
  return file.getUrl();
}
