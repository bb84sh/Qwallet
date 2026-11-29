#!/usr/bin/env bash
# A private test validator for QWallet development, on its own ports (RPC 127.0.0.1:28899, websocket 28900,
# faucet 29900, gossip 28001, dynamic 28002-28100). qpt and qproof are loaded at their mainnet addresses from
# programs/ (run scripts/fetch-programs.sh first), upgradeable by keys/deploy-authority.json (created on first run).
#
#   QWALLET_VALIDATOR=/path/to/solana-test-validator   default: solana-test-validator on PATH, else /opt/solana-4.1.2/...
#   LEDGER=/path                                       default: /var/tmp/qwallet-localnet
#   KEEP=1                                             keep the ledger instead of resetting it
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
validator="${QWALLET_VALIDATOR:-$(command -v solana-test-validator || echo /opt/solana-4.1.2/solana-release/bin/solana-test-validator)}"
keygen="$(dirname "$validator")/solana-keygen"
[ -x "$keygen" ] || keygen="$(command -v solana-keygen)"
programs="${PROGRAMS_DIR:-$root/programs}"
ledger="${LEDGER:-/var/tmp/qwallet-localnet}"
for p in qpt qproof; do
  [ -f "$programs/$p.so" ] || { echo "missing $programs/$p.so: run scripts/fetch-programs.sh first" >&2; exit 1; }
done
mkdir -p "$root/keys"
auth="$root/keys/deploy-authority.json"
[ -f "$auth" ] || "$keygen" new --no-bip39-passphrase --silent -o "$auth"
auth_pub="$("$keygen" pubkey "$auth")"
reset=--reset; [ "${KEEP:-}" = 1 ] && reset=
exec "$validator" --ledger "$ledger" $reset --quiet \
  --rpc-port 28899 --faucet-port 29900 --gossip-port 28001 --dynamic-port-range 28002-28100 \
  --upgradeable-program E4cwdChwHz3bqfeLUdJcRnPSsgKBEz7mwov1qCHgEmsK "$programs/qpt.so" "$auth_pub" \
  --upgradeable-program 6pxqWGoxSRBwmL6GJie9BD43HGe3ybFu9xmJQ24TvcXB "$programs/qproof.so" "$auth_pub"
