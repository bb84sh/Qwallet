# QWallet development

How to build QWallet, run it against a private test validator, run the tests, and host your own relayer.

## Build

Prerequisites:
- [Node.js](https://nodejs.org) 22+;
- [rustup](https://rustup.rs);
- for the local validator and the programs, the [Solana CLI](https://docs.anza.xyz/cli/install) (`solana`, `solana-test-validator`, `solana-keygen`).

```sh
npm ci
npm run build:wasm       # wasm-signer/ -> wasm/falcon512.wasm, falcon-verify/ -> wasm/falcon512-verify.wasm
npm run build:ext        # release build -> extension/dist (Solana mainnet)
npm run build:ext:dev    # dev build -> extension/dist-dev (adds the local test validator and makes it the default)
npm run package          # release build + downloads/QWallet-by-BB84-<version>.zip and .sha256
```

Every build writes `licenses/THIRD-PARTY.txt` and `licenses/credits.json` from esbuild's metafile, listing every npm package that ends up in the bundles with its license text.

## Local test validator

```sh
npm run fetch-programs              # downloads the mainnet qpt and qproof binaries into programs/
npm run localnet &                  # RPC 127.0.0.1:28899; ledger /var/tmp/qwallet-localnet (LEDGER=...), reset unless KEEP=1
node scripts/setup-local.mjs        # relayer key, qpt table, qproof config, a seed pool and its receipt (once per ledger)
node relayer/server.mjs &           # local relayer on 127.0.0.1:8787; also serves the test dApp at /dapp/
node scripts/build-dapp.mjs         # the test dApp
```

**The seed pool** comes from bb84's QRNG tool on Braket's local simulator if you set `QRNG_SCRIPT` (and optionally `QRNG_PYTHON`). Without it, it comes from the OS's random generator, with backend `local:os-random`. Either way the receipt is labelled `LocalSimulator`, and it's never a quantum device.

**After a ledger reset:**
1. delete `keys/localnet-pool-used.json` and `keys/localnet-lookup-tables.json`;
2. run `setup-local.mjs` again;
3. restart the relayer.

## Tests

On the local validator, with the local relayer running and the dev build (`npm run build:ext:dev`):

| Test | Checks | Covers |
|---|---|---|
| `node test/e2e-wrap.mjs` | 13 | Wrapping and relaying from Node, plus attacks on the relayer (tampering, replay, spending its SOL, underpaying) |
| `node test/extension-e2e.mjs` | 18 | The extension in headless Chromium with a Wallet Standard test dApp: connect, send, sign, lock, too-big, extra signer |
| `node test/actions-e2e.mjs` | 13 | Token create, mint, burn and send; staking; backup and restore |
| `node test/console-e2e.mjs` | 6 | A not-registered wallet connecting: error, setup window, Console |
| `node test/export-owner.mjs` | 6 | Owner key export |
| `node test/register-min.mjs` | 3 | Registering with exactly 0.01 SOL |
| `node test/qpu-e2e.mjs` | 9 | QPU-seeded keys against `test/mock-gateway.mjs` (same API as the gateway; not a QPU) |

The browser tests use Playwright's Chromium: run `npx playwright install chromium` once.

The `test/mainnet-*.mjs`, `test/dapp-*.mjs`, `test/ui-screens.mjs` and `test/real-dapp-check.mjs` scripts run on mainnet with funded keys in `keys/`. Some of them send real transactions; each says so at the top.

## How a request flows

1. **The dApp builds a transaction** for the quantum wallet (a qpt PDA). `lib/wrap.js` reads it, legacy or v0 with lookup tables resolved. It then:
   - splits out compute-budget instructions;
   - refuses other signers;
   - appends a transfer that repays the relayer;
   - checks the wrapped size against 1,232 bytes.
2. **The extension shows each step.** After approval, it Falcon-signs `bb84-qpt-execute-v1 ‖ qpt ‖ entry ‖ nonce ‖ expiry slot ‖ sha256(instructions)`.
3. **The relayer (`POST /api/relay`):**
   - checks the repayment, and that its own account is used nowhere else;
   - verifies the Falcon signature off-chain with `solana-falcon512` 0.1.2, the crate the mainnet program uses;
   - simulates, sizes the compute limit, pays and sends: legacy, or v0 with its own lookup table when bigger.
4. **On-chain:** qpt's `execute_pq` verifies Falcon-512, increments the nonce, and runs the instructions with the quantum wallet PDA signing.

## Running your own relayer

The relayer is `relayer/server.mjs`.

**Environment:**

| Variable | What |
|---|---|
| `NETWORK` | `localnet` or `mainnet` |
| `PORT` | default 8787 (localnet) or 8788 (mainnet) |
| `HOST` | default 127.0.0.1 |
| `KEYS_DIR` | the relayer key, `<network>-state.json`, the seed pool and its bookkeeping |
| `RELAYER_KEYPAIR` | the fee payer's key file |
| `RPC_URL` | upstream RPC |
| `TRUST_PROXY=1` | behind nginx: take the client IP from `X-Real-IP` |

**Routes:**
- `GET /api/info`
- `POST /api/seed`: one 1,024-bit seed-pool chunk, each handed out once.
- `POST /api/relay`
- `POST /api/rpc`: an allowlisted read proxy for the extension. Public mainnet RPC refuses browser-extension origins.
- `POST /api/faucet`: localnet only.

**Mainnet setup:**
1. `node scripts/setup-mainnet.mjs` makes the relayer key and a seed pool. Set `QRNG_SCRIPT` to bb84's `qrng_braket.py`. Use `QRNG_ARGS` for a real QPU run; without it, the pool comes from the local simulator and its receipt says so.
2. It also writes `export/mainnet-receipt.json`, which holds hashes only. Record it with qproof's configured relayer key using `scripts/record-receipt.mjs` (dry run first, then `--send`). Until it's recorded, the relayer hands out no seeds.
3. Fund the relayer key with SOL.
4. Install it as a service: `deploy/install.sh` sets up `deploy/qwallet-relayer.service` (its own user, `ProtectSystem=strict`, state in `/var/lib/qwallet`). `deploy/nginx-relayerqwallet.bb84.fun.conf` is an example nginx site that serves only `/api/`, with rate limits.
5. Point the extension at your relayer: set `relayer` for the network in `lib/networks.js`, and add its URL to `host_permissions` in `extension/static/manifest.json`.

**Relayer safety:**
- **It holds only its fee key, never user keys.**
- **Its key signs the outer transaction,** so `checkRelayRequest` allows the relayer's address only as the recipient of the final repayment.
- **Lookup tables cost rent:** at most 64 new addresses per IP per hour and 512 in total.
