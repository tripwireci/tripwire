#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

payload=$(python3 - <<'PY'
import json
import pathlib
import xml.etree.ElementTree as ET

key_file, = pathlib.Path("site/assets-root").glob("????????????????????????????????.txt")
key = key_file.read_text()
if key != key_file.stem:
    raise SystemExit("IndexNow key does not match filename")
urls = [node.text.strip() for node in ET.parse("site/public/sitemap.xml").iterfind(".//{*}loc")]
host = "tripwireci.com"
print(json.dumps(dict(host=host, key=key, keyLocation=f"https://{host}/{key}.txt", urlList=urls)))
PY
)
status=$(curl -sS -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' \
  --data-binary @- https://api.indexnow.org/indexnow <<< "$payload")
printf '%s\n' "$status"
[[ "$status" == 200 || "$status" == 202 ]]
