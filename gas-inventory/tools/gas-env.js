/**
 * Apps Script のグローバルを最小限だけ模倣して src/*.gs を読み込むための共通モジュール。
 * テスト（test/run_tests.js）とローカル集計（tools/analyze.js）の両方から使います。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const SCRIPT_PROPERTIES = {};

function installStubs() {
  global.PropertiesService = {
    getScriptProperties: () => ({
      getProperty: (k) => (k in SCRIPT_PROPERTIES ? SCRIPT_PROPERTIES[k] : null)
    })
  };

  global.MimeType = {
    CSV: 'text/csv',
    PLAIN_TEXT: 'text/plain',
    GOOGLE_SHEETS: 'application/vnd.google-apps.spreadsheet',
    MICROSOFT_EXCEL: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  };

  global.Utilities = {
    DigestAlgorithm: { MD5: 'MD5' },
    Charset: { UTF_8: 'UTF-8' },
    computeDigest(_alg, value) {
      const buf = crypto.createHash('md5').update(value, 'utf8').digest();
      return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
    },
    formatDate(date, _tz, fmt) {
      const p = (n) => String(n).padStart(2, '0');
      return fmt
        .replace('yyyy', date.getFullYear())
        .replace('MM', p(date.getMonth() + 1))
        .replace('dd', p(date.getDate()))
        .replace('HH', p(date.getHours()))
        .replace('mm', p(date.getMinutes()))
        .replace('ss', p(date.getSeconds()));
    },
    parseCsv(text, delimiter = ',') {
      const rows = [];
      let row = [], field = '', quoted = false;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
          if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
          else if (c === '"') quoted = false;
          else field += c;
        } else if (c === '"') quoted = true;
        else if (c === delimiter) { row.push(field); field = ''; }
        else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
        else if (c !== '\r') field += c;
      }
      if (field !== '' || row.length) { row.push(field); rows.push(row); }
      return rows;
    }
  };
}

/** src/*.gs をグローバルスコープに読み込む */
function loadSources(files) {
  files.forEach((f) => {
    const code = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    vm.runInThisContext(code, { filename: f });
  });
}

/** Shift_JIS(CP932) でも UTF-8 でも読めるように CSV を文字列で返す */
function readCsvText(file) {
  const buf = fs.readFileSync(file);
  const asUtf8 = buf.toString('utf8');
  if (!asUtf8.includes('�')) return asUtf8.replace(/^﻿/, '');

  for (const enc of ['CP932', 'SHIFT_JIS']) {
    try {
      return execFileSync('iconv', ['-f', enc, '-t', 'UTF-8', file], { maxBuffer: 64 * 1024 * 1024 }).toString('utf8');
    } catch (e) { /* 次のエンコーディングを試す */ }
  }
  throw new Error(`文字コードを判定できませんでした: ${file}`);
}

module.exports = { installStubs, loadSources, readCsvText, SCRIPT_PROPERTIES };
