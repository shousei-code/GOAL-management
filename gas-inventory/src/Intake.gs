/** Drive フォルダの監視と、RAW シートへの取込 */

function getIntakeFolder_() {
  var id = CONFIG.INTAKE_FOLDER_ID;
  if (!id) throw new Error('INTAKE_FOLDER_ID が未設定です（スクリプト プロパティに設定してください）');
  return DriveApp.getFolderById(id);
}

/** 指定 ID のフォルダ、無ければ親の下に名前で作る／拾う */
function resolveFolder_(id, parent, name) {
  if (id) return DriveApp.getFolderById(id);
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

/** 取込フォルダ直下のファイルを、更新日時の古い順で返す */
function listIntakeFiles_() {
  var files = [];
  var it = getIntakeFolder_().getFiles();
  while (it.hasNext()) files.push(it.next());
  files.sort(function (a, b) { return a.getLastUpdated() - b.getLastUpdated(); });
  return files.slice(0, CONFIG.MAX_FILES_PER_RUN);
}

/** ファイル 1 件を RAW シートへ取り込む（同じ内容の再取込はスキップ） */
function importFile_(file) {
  var parsed = parseFile_(file);
  var ym = parsed.ym;
  var note = '';
  if (!ym) {
    ym = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM');
    note = 'ファイル名から年月を読み取れなかったため取込月（' + ym + '）を使いました';
  }

  var sheetName = parsed.kind === 'ORDER' ? SHEETS.RAW_ORDER : SHEETS.RAW_SHIP;
  var known = existingHashes_(sheetName);
  var seq = {};
  var stamp = nowStr_();
  var rows = [];
  var skipped = 0;

  parsed.rows.forEach(function (r) {
    var base = parsed.kind === 'ORDER'
      ? [ym, r.orderNo, r.sku, r.productName, r.itemCount].join('|')
      : [ym, r.orderNo, r.shipTo, r.size, r.col6, r.col7].join('|');

    seq[base] = (seq[base] || 0) + 1;
    var hash = rowHash_([base, seq[base]]);
    if (known[hash]) { skipped++; return; }
    known[hash] = true;

    if (parsed.kind === 'ORDER') {
      rows.push([ym, r.orderNo, r.sku, r.productName, toNumber_(r.itemCount), r.shipTo, r.orderer,
        parsed.quantityMode, file.getName(), stamp, hash]);
    } else {
      rows.push([ym, r.orderNo, r.orderer, r.shipTo, r.size, r.col6, r.col7, file.getName(), stamp, hash]);
    }
  });

  appendRows_(sheetName, rows);

  // 受注明細 CSV に送料まで入っている月がある。入っていれば送料側にも取り込む
  var extraShip = 0;
  if (parsed.kind === 'ORDER') {
    extraShip = importShippingFromOrderRows_(parsed.rows, ym, file.getName(), stamp);
  }

  return {
    kind: parsed.kind === 'ORDER' ? '受注明細' : '送料',
    ym: ym,
    read: parsed.readCount,
    added: rows.length + extraShip,
    skipped: skipped,
    note: note + (extraShip ? ' / 同じファイルから送料 ' + extraShip + ' 件も取り込みました' : '')
  };
}

/**
 * 受注明細のファイルに送料の列が入っている場合、注文ごとに 1 件だけ送料 RAW へ取り込む。
 * （同じ注文の行すべてに同じ送料が繰り返し入っているため、1 件に畳む）
 * @return {number} 追加した件数
 */
function importShippingFromOrderRows_(rows, ym, fileName, stamp) {
  var byOrder = {};
  var order = [];
  rows.forEach(function (r) {
    if (toNumber_(r.col7) <= 0 && toNumber_(r.col6) <= 0) return;   // 送料の記載なし
    if (byOrder[r.orderNo]) return;
    byOrder[r.orderNo] = r;
    order.push(r.orderNo);
  });
  if (!order.length) return 0;

  var known = existingHashes_(SHEETS.RAW_SHIP);
  var out = [];
  order.forEach(function (no) {
    var r = byOrder[no];
    var hash = rowHash_([[ym, no, r.shipTo, r.size, r.col6, r.col7].join('|'), 1]);
    if (known[hash]) return;
    known[hash] = true;
    out.push([ym, no, r.orderer, r.shipTo, r.size, r.col6, r.col7, fileName, stamp, hash]);
  });

  appendRows_(SHEETS.RAW_SHIP, out);
  return out.length;
}
