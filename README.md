# QWallet by BB84

**A quantum-safe Solana wallet.** QWallet is a browser extension whose account is a **Falcon-512 smart account** instead of an Ed25519 keypair. Every action is authorised by a post-quantum signature that a program on Solana checks on-chain. It runs on **Solana mainnet today**, with no change to Solana.

> ⚠️ **Experimental and unaudited.** Use small amounts. By [BB84](https://www.bb84.sh).

- **Overview for users:** [docs/overview.md](docs/overview.md)
- **Proof on mainnet** (real transactions, verifiable on Explorer): [docs/mainnet-tests.md](docs/mainnet-tests.md)
- **Development, tests and running your own relayer:** [docs/development.md](docs/development.md)

---

## Features

- **Send and receive** SOL, SPL and Token-2022 tokens, with a QR code for receiving.
- **Swap** through Jupiter and Raydium. The wallet asks their APIs to build the swap, then signs it with Falcon-512.
- **Create tokens** whose mint authority is your quantum wallet, plus **mint** and **burn**.
- **Stake** SOL with a validator. Your Falcon key controls the stake account.
- **Keys born on a quantum computer** (optional, paid in USDC): your key's randomness can be measured on a real QPU (Rigetti or IQM on Amazon Braket) through the bb84 Quantum Gateway. The job is recorded on Solana as a proof receipt.
- **Q-Day switch:** one-way. After it, only post-quantum signatures can move your funds.
- **Password-encrypted keys** with auto-lock, plus an **encrypted backup** and restore.
- **Console:** every dApp request and error, to find problems fast.
- **dApp connection (in progress):** QWallet registers through the Wallet Standard, so dApps list it. See [dApps](#dapps).

## Install

### Option A: download a release

1. Download `QWallet-by-BB84-<version>.zip` from [Releases](../../releases) and unzip it into a folder you'll keep.
2. Open `chrome://extensions` (Brave: `brave://extensions`, Edge: `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped `QWallet-by-BB84` folder.
4. Pin **QWallet by BB84** from the puzzle-piece menu.

### Option B: build from source

You need [Node.js](https://nodejs.org) 22 or newer and [rustup](https://rustup.rs). The Rust crates pin their own toolchain and the `wasm32-unknown-unknown` target.

```sh
git clone https://github.com/bb84sh/Qwallet.git
cd Qwallet
npm ci
npm run build:wasm      # Falcon-512 signer and verifier -> wasm/
npm run package         # release build -> extension/dist and downloads/QWallet-by-BB84-<version>.zip
```

Then load `extension/dist` with **Load unpacked**, as in steps 2–4 above.

**Updating:** replace the folder's files with the new version, press the **reload** icon on QWallet in `chrome://extensions`, and refresh any open dApp tabs. Your wallet and password are kept.

## Use

1. **Set a password.** It encrypts your keys in this browser. It can't be recovered, so keep it safe.
2. **Create your wallet.** Choose a real quantum computer (paid in USDC) or the free QWallet seed pool.
   - QWallet makes two keys: an **owner key**, a normal Solana key used for setup, and your **Falcon-512 key**.
   - The free pool's on-chain receipt names its source. Today it's a simulator, so pick a QPU for real qubits.
3. **Send about 0.02 SOL to the owner key.** Setup step 1 shows it, with a Copy button. Registering needs 0.00871 SOL, of which 0.0087 SOL is rent kept for good.
4. **Press Register**, then **Add** to move SOL into your quantum wallet.
5. **Back up:** Settings → Backup.
6. **Optional: switch on Q-Day.** From then on, only your Falcon key can move funds. This can't be undone.

Your **quantum wallet address** looks like any Solana address and can receive from anyone, but no private key exists for it: it's a program address that only your Falcon key controls.
- You can **export the owner key** (Settings → Owner key) to import it into Phantom or Solflare.
- Until Q-Day is on, the owner key can also move your quantum wallet's funds, so never share it.

Each action costs about 0.000019 SOL in fees. A relayer pays the network fee and is repaid from your wallet in the same transaction, so you don't need a separate fee wallet.

## dApps

> 🚧 **Connecting to dApp websites is still in progress.** Most dApps are built for wallets that sign with an Ed25519 key: they ask the wallet to sign a message to log in, or to sign the exact transaction they built. A quantum wallet has no Ed25519 key, so QWallet wraps each transaction in its own Falcon-signed transaction, and not every dApp accepts that yet.

- **What works today:** protocols' own APIs. The built-in Swap, sends, token creation, minting and burning all work on mainnet; see [docs/mainnet-tests.md](docs/mainnet-tests.md).
- **Simple dApp actions** work through **Connect Wallet → QWallet**.
- **Never possible:** "Sign in with Solana" (message signing).
- **Too big for one transaction:** the 666-byte Falcon signature takes about half of Solana's 1,232 bytes, so some swap routes don't fit. jup.ag's default routes are 4–17 bytes over today. QWallet tells you before you approve.
- **If a dApp won't connect:** open the **Console** (the icon next to the lock). It shows what's missing and every request with its error.

## How it works

```
you / a dApp ── builds a normal Solana transaction for your quantum wallet address
      │
QWallet (extension) ── shows each step, you approve, it signs with Falcon-512:
      │                tag ‖ program ‖ entry ‖ nonce ‖ expiry ‖ sha256(instructions)
relayer ── checks the Falcon signature, simulates, pays the network fee, sends
      │
qpt program (Solana) ── verifies Falcon-512 on-chain, then runs the instructions with your
                        quantum wallet as the signer, and repays the relayer
```

| On Solana mainnet | Address |
|---|---|
| qpt: Falcon-512 accounts, `execute_pq` | `E4cwdChwHz3bqfeLUdJcRnPSsgKBEz7mwov1qCHgEmsK` |
| qproof: QPU job receipts | `6pxqWGoxSRBwmL6GJie9BD43HGe3ybFu9xmJQ24TvcXB` |
| QWallet relayer (default) | https://relayerqwallet.bb84.fun |
| bb84 Quantum Gateway | https://gateway.bb84.fun |

- **The relayer never holds user keys.**
  - It can't change a request: the Falcon signature covers every instruction, a nonce and an expiry.
  - It checks Falcon itself, with the same verifier code as the on-chain program, before spending anything.
- **Running your own:** see [docs/development.md](docs/development.md).

## Repository layout

| Path | What |
|---|---|
| `extension/` | The Chrome extension (Manifest V3): `src/` (background service worker, popup, approval window, Wallet Standard registration), `static/` (pages, styles, fonts, icons) |
| `lib/` | Shared code: transaction wrapping, wallet operations, swaps, tokens, staking, QPU keys, qpt client |
| `relayer/` | The relayer server |
| `wasm-signer/` | Falcon-512 key generation and signing, Rust → WebAssembly (falcon-rust) |
| `falcon-verify/` | The relayer's Falcon check, Rust → WebAssembly (solana-falcon512, as on-chain) |
| `scripts/` | Build, package, local test validator, setup |
| `deploy/` | systemd service, installer and nginx site for a hosted relayer |
| `test/` | End-to-end tests (Node and headless Chromium), a test dApp and a mock Quantum Gateway |

## Security and limits

- **Unaudited and experimental.** The Falcon signing library (`falcon-rust`) isn't hardened against timing attacks.
- **Keys:**
  - Keys are encrypted in your browser: AES-256-GCM, with the key derived from your password via PBKDF2-SHA256 (600,000 rounds).
  - There's no seed phrase. The encrypted backup file is your recovery.
- **Not quantum-safe yet:**
  - the owner key, until Q-Day;
  - the relayer's fee key;
  - the qpt program's upgrade key (all Ed25519);
  - Solana's own fee payers and votes.

## Credits

- **Icons:** [Lucide](https://lucide.dev) (ISC).
- **Fonts:** Geist (Vercel) and JetBrains Mono (JetBrains), SIL Open Font License 1.1.
- **Solana logo:** a trademark of the Solana Foundation, shown only to identify SOL. QWallet isn't affiliated with or endorsed by the Solana Foundation.
- **Falcon-512:** [falcon-rust](https://crates.io/crates/falcon-rust) (MIT) in the browser; [solana-falcon512](https://github.com/blueshift-gg/solana-falcon512) by blueshift (MIT) on-chain.
- **License texts:** every build writes the texts of all bundled open-source packages to `extension/dist/licenses/THIRD-PARTY.txt`. In the wallet, they're under **Settings → About and credits**.

## License

[MIT](LICENSE), © 2026 BB84. The fonts and bundled packages keep their own licenses (see Credits). The BB84 name and logo are BB84's.
