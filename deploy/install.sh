#!/usr/bin/env bash
# Installs or updates the mainnet relayer service from this checkout (run as root).
#   code   -> /opt/qwallet        (relayer/, lib/, wasm/falcon512-verify.wasm, production node_modules)
#   keys   -> /var/lib/qwallet    (first install only: mainnet relayer key, state, seed pool, bookkeeping)
set -euo pipefail
src="$(cd "$(dirname "$0")/.." && pwd)"
id qwallet >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin qwallet
install -d -m 755 /opt/qwallet /opt/qwallet/wasm
rm -rf /opt/qwallet/relayer /opt/qwallet/lib
cp -r "$src/relayer" "$src/lib" /opt/qwallet/
install -m 644 "$src/wasm/falcon512-verify.wasm" /opt/qwallet/wasm/
install -m 644 "$src/package.json" "$src/package-lock.json" /opt/qwallet/
(cd /opt/qwallet && npm ci --omit=dev --no-audit --no-fund --ignore-scripts >/dev/null)
if [ ! -d /var/lib/qwallet ]; then
  install -d -m 700 -o qwallet -g qwallet /var/lib/qwallet
  for f in mainnet-relayer.json mainnet-state.json seed-pool-mainnet.json mainnet-pool-used.json mainnet-lookup-tables.json; do
    [ -f "$src/keys/$f" ] && install -m 600 -o qwallet -g qwallet "$src/keys/$f" /var/lib/qwallet/
  done
fi
install -m 644 "$src/deploy/qwallet-relayer.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable qwallet-relayer >/dev/null
systemctl restart qwallet-relayer
