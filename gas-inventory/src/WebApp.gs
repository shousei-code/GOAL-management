/**
 * Pattern B 用：PC のスクリプトから直接 CSV を投げ込む受け口。
 *
 * デプロイ > 新しいデプロイ > ウェブアプリ（アクセス: 全員）で公開し、
 * スクリプト プロパティ WEBAPP_TOKEN に十分長いランダム文字列を設定してください。
 *
 *   curl -X POST "$WEBAPP_URL" \
 *     -H 'Content-Type: application/json' \
 *     -d '{"token":"...","filename":"shipment_2026-10.csv","content":"<base64>"}'
 */
function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents);
    var expected = CONFIG.WEBAPP_TOKEN;

    if (!expected || body.token !== expected) {
      return json_({ ok: false, error: 'unauthorized' });
    }
    if (!body.filename || !body.content) {
      return json_({ ok: false, error: 'filename と content は必須です' });
    }

    var bytes = Utilities.base64Decode(body.content);
    var blob = Utilities.newBlob(bytes, body.mimeType || MimeType.CSV, body.filename);
    var file = getIntakeFolder_().createFile(blob);

    if (body.importNow === false) {
      return json_({ ok: true, fileId: file.getId(), imported: false });
    }

    var r = importFile_(file);
    writeLog_(file.getName(), r.kind, r.read, r.added, r.skipped, 'OK', 'Web App 経由');
    var archive = resolveFolder_(CONFIG.ARCHIVE_FOLDER_ID, getIntakeFolder_(), '処理済み');
    file.moveTo(resolveFolder_('', archive, Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM')));
    if (r.added > 0) recalculate();

    return json_({ ok: true, fileId: file.getId(), imported: true, added: r.added, skipped: r.skipped });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
