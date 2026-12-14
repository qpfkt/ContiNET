#!/bin/sh
# Rebuild setup.sh from src/. Run this after changing anything in src/.
set -eu
cd "$(dirname "$0")"
python3 - <<'PY'
src = open("src/setup.sh.in", encoding="utf-8").read()
py = open("src/vpn.py", encoding="utf-8").read().rstrip("\n")
assert src.count("@@VPN_PY@@") == 1 and "VPN_PY_EOF" not in py and "\t" not in src + py
out = src.replace("@@VPN_PY@@", py)
open("setup.sh", "w", encoding="utf-8").write(out)
PY
chmod 755 setup.sh
 echo "Built setup.sh"
