#!/usr/bin/env bash
# Downloads the mainnet qpt and qproof programs into programs/, for the local test validator (scripts/localnet.sh).
# These are the exact binaries deployed on Solana mainnet. Needs the Solana CLI (solana program dump).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
solana_bin="${SOLANA_BIN:-$(command -v solana || echo /opt/solana-4.1.2/solana-release/bin/solana)}"
url="${SOLANA_URL:-https://api.mainnet-beta.solana.com}"
mkdir -p "$root/programs"
"$solana_bin" program dump --url "$url" E4cwdChwHz3bqfeLUdJcRnPSsgKBEz7mwov1qCHgEmsK "$root/programs/qpt.so"
"$solana_bin" program dump --url "$url" 6pxqWGoxSRBwmL6GJie9BD43HGe3ybFu9xmJQ24TvcXB "$root/programs/qproof.so"
ls -la "$root/programs"
