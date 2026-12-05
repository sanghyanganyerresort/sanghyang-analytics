#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PYTHONPATH="${SCRIPT_DIR}${PYTHONPATH:+:${PYTHONPATH}}"

echo "Memuat konfigurasi API modern dari .env dan menyiapkan salinan data lokal vhp-linux (sumber Windows VHP tetap baca-saja)..."
python3 -m vhp_linux.cli bootstrap >/dev/null
python3 -m vhp_linux.cli config "$@" | python3 -c '
import json, sys
cfg = json.load(sys.stdin)
print("Aplikasi Web :", cfg["api_base_url"])
print("API Modern   :", cfg["api_v1_url"])
print("Cloud Status :", cfg["api_cloud_status_url"], "(" + cfg["cloud_appserver_url"] + ", readonly=" + str(cfg["cloud_readonly"]) + ")")
print("API Docs     :", cfg["api_docs_url"])
print("OpenAPI JSON :", cfg["api_openapi_url"])
print("Mode Akses   :", cfg["access_mode"], "(auth_required=" + str(cfg["auth_required"]) + ", data_mode=" + cfg["data_mode"] + ")")
'
exec python3 -m vhp_linux.cli serve "$@"
