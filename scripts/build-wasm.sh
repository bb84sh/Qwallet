#!/usr/bin/env bash
# Builds the two WebAssembly modules into wasm/:
#   falcon512.wasm         Falcon-512 key generation and signing for the extension (wasm-signer/, falcon-rust)
#   falcon512-verify.wasm  the relayer's Falcon check, the same code as the on-chain program (falcon-verify/, solana-falcon512)
# Needs rustup; each crate pins its toolchain and the wasm32 target in rust-toolchain.toml.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
target="${CARGO_TARGET_DIR:-$root/target}"
mkdir -p "$root/wasm"
(cd "$root/wasm-signer" && CARGO_TARGET_DIR="$target" cargo build --release)
cp "$target/wasm32-unknown-unknown/release/qpt_wasm.wasm" "$root/wasm/falcon512.wasm"
(cd "$root/falcon-verify" && CARGO_TARGET_DIR="$target" cargo build --release)
cp "$target/wasm32-unknown-unknown/release/qwallet_falcon_verify.wasm" "$root/wasm/falcon512-verify.wasm"
ls -la "$root/wasm"
