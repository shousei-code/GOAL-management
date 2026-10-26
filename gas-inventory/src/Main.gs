/** エントリーポイント（トリガー・メニュー） */

/**
 * 取込フォルダを巡回して、未処理ファイルをすべて取り込む。
 * 時間主導型トリガーから 10 分おきに呼ぶのがおすすめ。
 */
function runImport() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    console.log('前回の実行がまだ終わっていないため、今回はスキップします');
    return;
  }

  var result = { ok: 0, ng: 0, added: 0 };
  try {
    ensureSheets_();
    var intake = getIntakeFolder_();
    var archive = resolveFolder_(CONFIG.ARCHIVE_FOLDER_ID, intake, '処理済み');
    var errors = resolveFolder_(CONFIG.ERROR_FOLDER_ID, intake, 'エラー');
    var files = listIntakeFiles_();

    files.forEach(function (file) {
      var name = file.getName();
      try {
        var r = importFile_(file);
        writeLog_(name, r.kind, r.read, r.added, r.skipped, 'OK', '');
        var monthly = resolveFolder_('', archive, Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM'));
        file.moveTo(monthly);
        result.ok++;
        result.added += r.added;
      } catch (e) {
        writeLog_(name, '-', 0, 0, 0, 'ERROR', String(e && e.message ? e.message : e));
        try { file.moveTo(errors); } catch (e2) { /* 移動できなくても取込は続ける */ }
        result.ng++;
      }
    });
  } finally {
    lock.releaseLock();
  }

  if (result.added > 0) recalculate();
  console.log('取込完了: 成功 %s 件 / 失敗 %s 件 / 追加 %s 行', result.ok, result.ng, result.added);
  return result;
}

/** 初回セットアップ：シート作成 + 10 分おきのトリガー登録 */
function setup() {
  ensureSheets_();

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runImport') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runImport').timeBased().everyMinutes(10).create();

  var intake = getIntakeFolder_();
  resolveFolder_(CONFIG.ARCHIVE_FOLDER_ID, intake, '処理済み');
  resolveFolder_(CONFIG.ERROR_FOLDER_ID, intake, 'エラー');

  return 'セットアップ完了: ' + getSpreadsheet_().getUrl();
}

/** スプレッドシートにメニューを足す */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('在庫・原価')
    .addItem('いま取り込む', 'runImport')
    .addItem('原価と在庫を再計算', 'recalculate')
    .addItem('月次集計を PDF 出力', 'exportMonthlyPdfFromMenu')
    .addSeparator()
    .addItem('初期セットアップ', 'setup')
    .toUi();
}

function exportMonthlyPdfFromMenu() {
  var url = exportMonthlyPdf();
  SpreadsheetApp.getUi().alert('PDF を作成しました:\n' + url);
}
