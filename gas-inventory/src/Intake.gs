/** Drive フォルダの監視と、明細シートへの取込 */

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

/** 取込フォルダの直下にあるファイルを、更新日時の古い順で返す */
function listIntakeFiles_() {
  var files = [];
  var it = getIntakeFolder_().getFiles();
  while (it.hasNext()) files.push(it.next());
  files.sort(function (a, b) { return a.getLastUpdated() - b.getLastUpdated(); });
  return files.slice(0, CONFIG.MAX_FILES_PER_RUN);
}

/**
 * 伝票単位でまとめて載っている送料を、明細行へ金額按分する。
 * 同じ伝票番号の行すべてに同額の送料が入っている場合は「伝票全体の送料」とみなし、
 * 重複計上を防ぐために 1 件ぶんだけを按分する。
 */
function allocateFreight_(records, key) {
  var groups = {};
  records.forEach(function (r) {
    if (!r.slipNo) return;
    (groups[r.slipNo] = groups[r.slipNo] || []).push(r);
  });

  Object.keys(groups).forEach(function (slip) {
    var rows = groups[slip];
    if (rows.length < 2) return;

    var first = rows[0][key];
    var allSame = rows.every(function (r) { return r[key] === first; });
    if (!allSame || first === 0) return;

    var base = rows.reduce(function (s, r) { return s + Math.abs(r.amount); }, 0);
    var assigned = 0;
    rows.forEach(function (r, i) {
      var v;
      if (i === rows.length - 1) {
        v = round_(first - assigned);            // 端数は最終行で吸収
      } else {
        v = base > 0 ? round_(first * Math.abs(r.amount) / base) : round_(first / rows.length);
        assigned += v;
      }
      r[key] = v;
    });
  });
}

/** 取込済みの SKU を商品マスタへ自動登録する */
function upsertMaster_(records) {
  var existing = {};
  readRows_(SHEETS.MASTER).forEach(function (r) {
    existing[normalizeText_(r['SKU'])] = true;
  });

  var add = [];
  var seen = {};
  records.forEach(function (r) {
    var sku = normalizeText_(r.sku);
    if (!sku || existing[sku] || seen[sku]) return;
    seen[sku] = true;
    add.push([sku, r.name, '', '', '自動登録 ' + nowStr_()]);
  });
  appendRows_(SHEETS.MASTER, add);
}

/** 解析済みレコードをシート行に変換（重複はスキップ） */
function buildRows_(parsed) {
  var kind = parsed.kind;
  var sheetName = kind === 'PURCHASE' ? SHEETS.PURCHASE : SHEETS.SHIPMENT;
  var known = existingHashes_(sheetName);
  var seq = {};
  var rows = [];
  var skipped = 0;
  var stamp = nowStr_();

  allocateFreight_(parsed.records, 'freight');
  if (kind === 'SHIPMENT') allocateFreight_(parsed.records, 'fee');

  parsed.records.forEach(function (r) {
    var base = [kind, ymd_(r.date), r.slipNo, r.sku, r.qty, r.amount].join('|');
    seq[base] = (seq[base] || 0) + 1;
    var hash = rowHash_([base, seq[base]]);
    if (known[hash]) { skipped++; return; }
    known[hash] = true;

    if (kind === 'PURCHASE') {
      var extra = CONFIG.INCLUDE_INBOUND_FREIGHT ? (r.freight + r.fee) : 0;
      var total = round_(r.amount + extra);
      rows.push([
        r.date, r.slipNo, r.sku, r.name, r.qty, r.unitPrice, r.amount,
        r.freight, r.fee, total, r.qty ? round_(total / r.qty) : 0, r.partner,
        r.source, stamp, hash
      ]);
    } else {
      rows.push([
        r.date, r.slipNo, r.sku, r.name, r.qty, r.unitPrice, r.amount,
        r.freight, r.freightCharged, r.fee, r.partner,
        '', '', '',                       // 原価単価 / 売上原価 / 粗利 は再計算で埋める
        r.source, stamp, hash
      ]);
    }
  });

  return { sheetName: sheetName, rows: rows, skipped: skipped };
}

/** ファイル 1 件を取り込む */
function importFile_(file) {
  var parsed = parseFile_(file);
  var built = buildRows_(parsed);
  appendRows_(built.sheetName, built.rows);
  upsertMaster_(parsed.records);
  return {
    kind: parsed.kind,
    read: parsed.readCount,
    added: built.rows.length,
    skipped: built.skipped
  };
}
