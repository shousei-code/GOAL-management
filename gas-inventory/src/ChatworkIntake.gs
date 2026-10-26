/**
 * ChatWork に届いた CSV を自動で取り込む。
 *
 * 毎月 ChatWork に CSV が上がるなら、誰かが PC にダウンロードする必要がなくなります。
 * GAS が直接 ChatWork から受け取って、そのままスプレッドシートに反映します。
 *
 * 【準備】スクリプト プロパティに次を登録してください。
 *   CHATWORK_TOKEN        ChatWork の API トークン
 *                         （ChatWork 右上のアイコン > サービス連携 > API Token で発行）
 *   CHATWORK_ROOM_ID      CSV が届くチャットのルーム ID
 *                         （そのチャットを開いたときの URL 末尾 #!rid123456789 の数字部分）
 *   CHATWORK_FILE_PATTERN 取り込むファイル名の条件（省略可・既定は CSV/Excel すべて）
 */

var CHATWORK_API = 'https://api.chatwork.com/v2';
var CHATWORK_SEEN_KEY = 'CHATWORK_SEEN_FILE_IDS';

function chatworkConfig_() {
  return {
    token: prop_('CHATWORK_TOKEN', ''),
    roomId: prop_('CHATWORK_ROOM_ID', ''),
    pattern: new RegExp(prop_('CHATWORK_FILE_PATTERN', '\\.(csv|tsv|xlsx|xls)$'), 'i')
  };
}

/** 取込済みの ChatWork ファイル ID（同じファイルを二度取り込まないため） */
function chatworkSeen_() {
  var raw = PropertiesService.getScriptProperties().getProperty(CHATWORK_SEEN_KEY) || '';
  var set = {};
  raw.split(',').forEach(function (id) { if (id) set[id] = true; });
  return set;
}

function saveChatworkSeen_(set) {
  // 増え続けないよう、新しい方から 500 件だけ残す
  var ids = Object.keys(set).slice(-500);
  PropertiesService.getScriptProperties().setProperty(CHATWORK_SEEN_KEY, ids.join(','));
}

function chatworkFetch_(path, token) {
  var res = UrlFetchApp.fetch(CHATWORK_API + path, {
    headers: { 'x-chatworktoken': token },
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) {
    throw new Error('ChatWork API エラー (' + code + '): ' + res.getContentText().slice(0, 200));
  }
  return JSON.parse(res.getContentText());
}

/**
 * ChatWork のルームに上がっているファイルを取込フォルダへ保存し、そのまま取込・集計する。
 * 時間主導型トリガーから 1 日 1 回ほど呼ぶ想定です。
 */
function importFromChatwork() {
  var cfg = chatworkConfig_();
  if (!cfg.token || !cfg.roomId) {
    console.log('CHATWORK_TOKEN / CHATWORK_ROOM_ID が未設定のため、ChatWork 取込はスキップします');
    return { saved: 0 };
  }

  var seen = chatworkSeen_();
  var files = chatworkFetch_('/rooms/' + cfg.roomId + '/files', cfg.token);
  var intake = getIntakeFolder_();
  var saved = 0;

  files.forEach(function (f) {
    var id = String(f.file_id);
    if (seen[id]) return;
    if (!cfg.pattern.test(f.filename || '')) return;

    try {
      var detail = chatworkFetch_(
        '/rooms/' + cfg.roomId + '/files/' + id + '?create_download_url=1', cfg.token);
      if (!detail.download_url) throw new Error('ダウンロード URL を取得できませんでした');

      // ダウンロード URL の有効期限は短いので、取得したらすぐ落とす
      var blob = UrlFetchApp.fetch(detail.download_url).getBlob().setName(f.filename);

      var name = f.filename;
      if (intake.getFilesByName(name).hasNext()) {
        name = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMddHHmmss') + '_' + name;
        blob.setName(name);
      }
      intake.createFile(blob);
      seen[id] = true;
      saved++;
      console.log('ChatWork から取得: %s', name);
    } catch (e) {
      writeLog_(f.filename || ('file_id:' + id), 'ChatWork', '', 0, 0, 0, 'ERROR',
        String(e && e.message ? e.message : e));
    }
  });

  saveChatworkSeen_(seen);
  if (saved > 0) runImport();
  return { saved: saved };
}

/** ChatWork 取込のトリガーを登録する（1 時間おき） */
function setupChatworkTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'importFromChatwork') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('importFromChatwork').timeBased().everyHours(1).create();
  return 'ChatWork 取込トリガーを登録しました（1 時間おき）';
}

/** 設定が正しいか確かめる。ルームに上がっているファイル名を 10 件まで表示します */
function testChatworkConnection() {
  var cfg = chatworkConfig_();
  if (!cfg.token || !cfg.roomId) return 'CHATWORK_TOKEN と CHATWORK_ROOM_ID を設定してください';

  var files = chatworkFetch_('/rooms/' + cfg.roomId + '/files', cfg.token);
  var names = files.slice(0, 10).map(function (f) {
    return f.filename + (cfg.pattern.test(f.filename || '') ? '  ← 取込対象' : '');
  });
  var message = '接続できました。見えているファイル ' + files.length + ' 件:\n' + names.join('\n');
  console.log(message);
  return message;
}
