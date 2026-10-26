/** エントリーポイント（トリガー・メニュー） */

/**
 * 取込フォルダを巡回して未処理の CSV を取り込み、集計を作り直す。
 * 時間主導型トリガーから 10 分おきに呼ぶ想定です。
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
    ensureMaster_();

    var intake = getIntakeFolder_();
    var archive = resolveFolder_(CONFIG.ARCHIVE_FOLDER_ID, intake, '処理済み');
    var errors = resolveFolder_(CONFIG.ERROR_FOLDER_ID, intake, 'エラー');

    listIntakeFiles_().forEach(function (file) {
      var name = file.getName();
      try {
        var r = importFile_(file);
        writeLog_(name, r.kind, r.ym, r.read, r.added, r.skipped, 'OK', r.note);
        file.moveTo(resolveFolder_('', archive, r.ym));
        result.ok++;
        result.added += r.added;
      } catch (e) {
        writeLog_(name, '-', '', 0, 0, 0, 'ERROR', String(e && e.message ? e.message : e));
        try { file.moveTo(errors); } catch (e2) { /* 移動できなくても取込は続ける */ }
        result.ng++;
      }
    });
  } finally {
    lock.releaseLock();
  }

  if (result.added > 0) rebuildAll();
  console.log('取込完了: 成功 %s 件 / 失敗 %s 件 / 追加 %s 行', result.ok, result.ng, result.added);
  return result;
}

/** 初回セットアップ：シート作成 + 商品マスタ投入 + 10 分おきのトリガー登録 */
function setup() {
  ensureSheets_();
  ensureMaster_();

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runImport') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runImport').timeBased().everyMinutes(10).create();
  if (gmailQuery_()) setupGmailTrigger();              // GMAIL_QUERY があれば Gmail 取込も登録
  if (chatworkConfig_().token) setupChatworkTrigger();  // ChatWork の設定があれば同じく登録

  var intake = getIntakeFolder_();
  resolveFolder_(CONFIG.ARCHIVE_FOLDER_ID, intake, '処理済み');
  resolveFolder_(CONFIG.ERROR_FOLDER_ID, intake, 'エラー');

  return 'セットアップ完了: ' + getSpreadsheet_().getUrl();
}

/** スプレッドシートにメニューを足す */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('部門別原価')
    .addItem('いま取り込む', 'runImport')
    .addItem('Gmail から取り込む', 'importFromGmail')
    .addItem('ChatWork から取り込む', 'importFromChatwork')
    .addItem('集計を作り直す', 'rebuildAll')
    .addItem('部門別集計を PDF 出力', 'exportSegmentPdfFromMenu')
    .addSeparator()
    .addItem('初期セットアップ', 'setup')
    .toUi();
}

function exportSegmentPdfFromMenu() {
  SpreadsheetApp.getUi().alert('PDF を作成しました:\n' + exportSegmentPdf());
}
