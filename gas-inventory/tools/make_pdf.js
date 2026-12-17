/**
 * analyze.js が出力した JSON から PDF を作る。
 *   node tools/analyze.js <明細> <送料> --json out.json
 *   node tools/make_pdf.js out.json 部門別原価.pdf
 *
 * Chromium（Playwright 同梱）で HTML を印刷しています。
 * 月ごとに 1 ページ（A4 横）。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const [, , jsonPath, outPath] = process.argv;
if (!jsonPath || !outPath) {
  console.error('使い方: node tools/make_pdf.js <analyze.js の JSON> <出力.pdf>');
  process.exit(1);
}

const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const isNum = (v) => typeof v === 'number' && !Number.isNaN(v);
const fmt = (v) => (isNum(v) ? (v === 0 ? '-' : v.toLocaleString('ja-JP')) : esc(v));

/** 1 か月ぶんの表を HTML にする */
function monthHtml(month) {
  const m = month.matrix;
  const title = String(m[0][0]);
  const subtitle = String(m[1][0]);
  const headerRow = m[3];

  const bodyRows = m.slice(4).map((row) => {
    const label = String(row[0]);
    if (row.slice(1).every((v) => v === '' || v === null)) {
      if (label === '') return '<tr class="spacer"><td colspan="' + row.length + '"></td></tr>';
      const cls = label.startsWith('▼') ? 'section' : 'note';
      return `<tr class="${cls}"><td colspan="${row.length}">${esc(label)}</td></tr>`;
    }
    const total = ['原価 計', '原価＋送料', '数量 計'].indexOf(label) >= 0;
    const sub = ['送料', '注文件数', '出荷口数'].indexOf(label) >= 0;
    const cls = total ? 'total' : (sub ? 'sub' : '');
    const cells = row.slice(1)
      .map((v, i) => `<td class="num${i === row.length - 2 ? ' grand' : ''}">${fmt(v)}</td>`)
      .join('');
    return `<tr class="${cls}"><th class="label">${esc(label)}</th>${cells}</tr>`;
  }).join('\n');

  return `<section class="page">
  <h1>${esc(title)}</h1>
  <p class="sub">${esc(subtitle)}</p>
  <table>
    <thead><tr><th class="label"></th>${
      headerRow.slice(1).map((h, i) =>
        `<th class="num${i === headerRow.length - 2 ? ' grand' : ''}">${esc(h)}</th>`).join('')
    }</tr></thead>
    <tbody>
${bodyRows}
    </tbody>
  </table>
</section>`;
}

const html = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><title>部門別 原価・送料</title>
<style>
  @page { size: A4 landscape; margin: 9mm 9mm; }
  * { box-sizing: border-box; }
  body { font-family: "IPAGothic", "Noto Sans CJK JP", sans-serif; color: #0f172a; margin: 0; }
  .page { page-break-after: always; }
  .page:last-child { page-break-after: auto; }
  h1 { font-size: 14pt; margin: 0 0 1.5mm; }
  p.sub { font-size: 7.5pt; color: #64748b; margin: 0 0 3mm; }
  table { width: 100%; border-collapse: collapse; font-size: 7pt; }
  th, td { padding: 0.85mm 1.4mm; border-bottom: 0.2mm solid #e2e8f0; }
  thead th { background: #1e3a8a; color: #fff; font-weight: bold; text-align: right; white-space: nowrap; }
  thead th.label { text-align: left; }
  th.label { text-align: left; font-weight: normal; white-space: nowrap;
             max-width: 68mm; overflow: hidden; text-overflow: ellipsis; }
  td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .grand { border-left: 0.3mm solid #94a3b8; font-weight: bold; }
  tr.section td { background: #dbeafe; font-weight: bold; padding-top: 1.5mm; }
  tr.total th, tr.total td { background: #f1f5f9; font-weight: bold; border-top: 0.3mm solid #94a3b8; }
  tr.sub th, tr.sub td { background: #f8fafc; }
  tr.spacer td { border: none; height: 1.8mm; }
  tr.note td { font-size: 7pt; color: #b45309; }
</style></head>
<body>
${data.months.map(monthHtml).join('\n')}
</body></html>`;

(async () => {
  const { chromium } = require('playwright');
  const tmpHtml = path.join(path.dirname(path.resolve(outPath)), '.make_pdf.html');
  fs.writeFileSync(tmpHtml, html, 'utf8');

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto('file://' + tmpHtml, { waitUntil: 'load' });
    await page.pdf({ path: outPath, format: 'A4', landscape: true, printBackground: true });
  } finally {
    await browser.close();
    fs.unlinkSync(tmpHtml);
  }
  console.log(`作成しました: ${path.resolve(outPath)}（${data.months.length} ページ）`);
})();
