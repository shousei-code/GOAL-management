#!/usr/bin/env python3
"""ダウンロードフォルダを見張って、新しい CSV を GAS Web App に送るスクリプト（Pattern B 用）。

使い方:
    export GAS_WEBAPP_URL="https://script.google.com/macros/s/xxxx/exec"
    export GAS_WEBAPP_TOKEN="スクリプトプロパティに入れたのと同じ文字列"
    python3 upload_watcher.py            # 1 回だけ実行（cron / タスクスケジューラ向け）
    python3 upload_watcher.py --watch    # 60 秒おきに常駐

送信済みファイルは ~/.gas_inventory_sent.json に記録するので、二重送信されません。
"""

import argparse
import base64
import json
import os
import re
import sys
import time
import urllib.request
from pathlib import Path

WATCH_DIR = Path(os.environ.get("GAS_WATCH_DIR", Path.home() / "Downloads"))
STATE_FILE = Path.home() / ".gas_inventory_sent.json"
# 取り込みたいファイル名だけを拾う（不要なダウンロードを送らないため）
PATTERN = re.compile(os.environ.get("GAS_FILE_PATTERN", r"(仕入|入荷|出荷|発送|売上|受注|purchase|order|shipment)"), re.I)
SUFFIXES = {".csv", ".tsv", ".xlsx", ".xls"}


def load_state():
    if STATE_FILE.exists():
        try:
            return json.loads(STATE_FILE.read_text())
        except json.JSONDecodeError:
            return {}
    return {}


def save_state(state):
    STATE_FILE.write_text(json.dumps(state, ensure_ascii=False, indent=2))


def post(url, token, path):
    payload = {
        "token": token,
        "filename": path.name,
        "content": base64.b64encode(path.read_bytes()).decode("ascii"),
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as res:
        return json.loads(res.read().decode("utf-8"))


def scan_once(url, token):
    state = load_state()
    sent = 0
    for path in sorted(WATCH_DIR.iterdir()):
        if not path.is_file() or path.suffix.lower() not in SUFFIXES:
            continue
        if not PATTERN.search(path.name):
            continue
        key = f"{path.name}:{path.stat().st_size}:{int(path.stat().st_mtime)}"
        if key in state:
            continue
        try:
            result = post(url, token, path)
        except Exception as exc:  # ネットワーク断などは次回に回す
            print(f"[NG] {path.name}: {exc}", file=sys.stderr)
            continue
        if result.get("ok"):
            state[key] = {"at": time.strftime("%Y-%m-%d %H:%M:%S"), "added": result.get("added", 0)}
            sent += 1
            print(f"[OK] {path.name} -> 追加 {result.get('added', 0)} 行 / 重複 {result.get('skipped', 0)} 行")
        else:
            print(f"[NG] {path.name}: {result.get('error')}", file=sys.stderr)
    save_state(state)
    return sent


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--watch", action="store_true", help="常駐して定期的に監視する")
    parser.add_argument("--interval", type=int, default=60, help="監視間隔（秒）")
    args = parser.parse_args()

    url = os.environ.get("GAS_WEBAPP_URL")
    token = os.environ.get("GAS_WEBAPP_TOKEN")
    if not url or not token:
        sys.exit("GAS_WEBAPP_URL と GAS_WEBAPP_TOKEN を環境変数に設定してください")
    if not WATCH_DIR.is_dir():
        sys.exit(f"監視フォルダがありません: {WATCH_DIR}")

    if args.watch:
        print(f"監視開始: {WATCH_DIR} ({args.interval} 秒おき)")
        while True:
            scan_once(url, token)
            time.sleep(args.interval)
    else:
        print(f"送信 {scan_once(url, token)} 件")


if __name__ == "__main__":
    main()
