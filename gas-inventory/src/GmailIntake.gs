/**
 * Gmail に届いた CSV を自動で取り込む（方式 C）。
 *
 * 受注明細・送料の CSV がメールで届くなら、ダウンロードすら不要になります。
 * スクリプト プロパティ GMAIL_QUERY に Gmail の検索条件を入れてください。
 *   例) from:system@example.com has:attachment filename:csv newer_than:90d
 *
 * 取り込んだスレッドには「取込済み」ラベルを付け、二度と処理しません。
 */

var GMAIL_LABEL = '取込済み';

function gmailQuery_() {
  return prop_('GMAIL_QUERY', '');
}

/** 時間主導型トリガーから呼ぶ。Gmail の添付を取込フォルダへ保存する */
function importFromGmail() {
  var query = gmailQuery_();
  if (!query) {
    console.log('GMAIL_QUERY が未設定のため、Gmail 取込はスキップします');
    return { saved: 0 };
  }

  var label = GmailApp.getUserLabelByName(GMAIL_LABEL) || GmailApp.createLabel(GMAIL_LABEL);
  var threads = GmailApp.search(query + ' -label:' + GMAIL_LABEL, 0, 20);
  var intake = getIntakeFolder_();
  var saved = 0;

  threads.forEach(function (thread) {
    thread.getMessages().forEach(function (msg) {
      msg.getAttachments().forEach(function (att) {
        var name = att.getName();
        if (!/\.(csv|tsv|xlsx|xls)$/i.test(name)) return;

        // 同名ファイルがすでに取込フォルダにあるときは日時を付けて区別する
        if (intake.getFilesByName(name).hasNext()) {
          name = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMddHHmmss') + '_' + name;
        }
        intake.createFile(att.copyBlob().setName(name));
        saved++;
      });
    });
    thread.addLabel(label);
  });

  console.log('Gmail から %s 件の添付を取込フォルダへ保存しました', saved);
  if (saved > 0) runImport();
  return { saved: saved };
}

/** Gmail 取込のトリガーを登録する（30 分おき） */
function setupGmailTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'importFromGmail') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('importFromGmail').timeBased().everyMinutes(30).create();
  return 'Gmail 取込トリガーを登録しました（30 分おき）';
}
