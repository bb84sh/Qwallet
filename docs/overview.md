# QWallet by BB84

**A quantum-safe Solana wallet, tested on Solana mainnet.**

QWallet is a browser extension for Chrome, Brave and Edge. Unlike ordinary Solana wallets, your account isn't protected by an Ed25519 key, the kind a future quantum computer could break. It's a **Falcon-512 smart account**: every action you take is authorised by a post-quantum signature that a program checks on Solana itself.

It runs on **Solana mainnet today**, with no changes to Solana needed.

> QWallet is experimental and unaudited. Use small amounts.

<!-- IMAGE 1: replace this block with ![QWallet wallet screen](./images/qwallet-home.png) -->
> 📷 **Image placeholder 1: the wallet screen.** The QWallet popup with the balance card, Send / Receive / Swap / More, and the token list. Suggested file: `qwallet-home.png`

---

## Why QWallet

Today, every Solana wallet is secured by an Ed25519 key. A large enough quantum computer could work out that key from your public address and move your funds.

QWallet signs with **Falcon-512**, a post-quantum signature scheme from NIST's standardisation process and the leading candidate for Solana's own post-quantum future. You get a wallet with post-quantum protection now, years before the network itself makes the switch.

## How it works

1. **You or a dApp create a transaction**, just as with any wallet.
2. **QWallet shows you exactly what it will do** and asks you to approve.
3. **QWallet signs it with your Falcon-512 key**, and the QWallet relayer sends it and pays the network fee.
4. **A program on Solana checks the Falcon signature**, then carries out the transaction from your quantum wallet. The fee is repaid from your wallet in the same transaction, a fraction of a cent.

Your quantum wallet address looks like any other Solana address. But it's a program address: **no private key exists for it**. Only your Falcon-512 key can move what's in it.

---

## Features

| | |
|---|---|
| **Send and receive** | SOL and any SPL token, with a QR code for receiving |
| **Swap** | Token swaps through Jupiter and Raydium, right inside the wallet |
| **Create tokens** | Launch your own SPL token. Only your Falcon key can ever mint more |
| **Mint and burn** | Manage the supply of tokens you created |
| **Stake** | Stake SOL with a validator; your Falcon key controls the stake |
| **Connect to dApps** *(in progress)* | Shows up in dApp wallet lists like any other wallet, with an approval window that lists each step. See [Works with dApps](#works-with-dapps) |
| **Activity** | Your recent transactions, with links to Solana Explorer |
| **Q-Day switch** | One switch, and only post-quantum signatures can move your funds, ever |
| **Password and auto-lock** | Keys encrypted in your browser; QWallet locks itself after 15 minutes |
| **Encrypted backup** | Back up your wallet to a file and restore it in any browser |
| **Console** | See every dApp request and any error, to fix problems fast |

---

## Keys born on a quantum computer

When you create a wallet, QWallet can generate your key's randomness on a **real quantum processor**. It lists the quantum computers available through the bb84 Quantum Gateway (Rigetti and IQM machines on Amazon Braket), with their live status and price, and you pick one.

- **How it's made:** the quantum computer measures qubits in superposition, producing truly random bits. QWallet mixes them with randomness from your browser and makes your Falcon-512 key, so nobody else ever knows it.
- **Checkable by anyone:** the quantum job is recorded on Solana as a proof receipt, and your key is registered together with that receipt. Anyone can check which quantum computer your key came from, and when.
- **Free option:** the QWallet seed pool costs nothing. Its on-chain receipt names its source; the current pool was made with a simulator, so pick a quantum computer if you want real qubits.

<!-- IMAGE 2: replace this block with ![Choosing a quantum computer](./images/qwallet-create.png) -->
> 📷 **Image placeholder 2: creating a wallet.** The "Create your quantum wallet" screen listing live quantum computers with their prices. Suggested file: `qwallet-create.png`

---

## Works with dApps

> 🚧 **Still in progress: connecting to dApp websites.** Most dApps are built for wallets that sign with an Ed25519 key. They ask the wallet to sign a message to log in ("Sign in with Solana"), or to sign the exact transaction the dApp built. A quantum wallet has no Ed25519 key. QWallet instead wraps each transaction in its own Falcon-signed transaction, and not every dApp accepts that yet. We're working on it.

**What works today: protocols' own APIs.** QWallet talks to protocols directly. Its built-in **Swap** asks Jupiter's and Raydium's APIs to build the swap for your quantum wallet, then signs it with Falcon-512. Sends, token creation, minting and burning work the same way. See [Proven on Solana mainnet](#proven-on-solana-mainnet) below.

**Connecting to a dApp website** (open the dApp, press **Connect Wallet**, choose **QWallet**) already works for simple actions. Some things can't work, or don't yet:
- **"Sign in with Solana" (message signing):** never possible. A quantum wallet has no Ed25519 key to sign a message with.
- **Very large transactions:** the post-quantum signature takes about half of Solana's transaction space. Some swap routes, including jup.ag's default ones today, are a few bytes too big. QWallet tells you before you approve anything.
- **Transactions that need a second signature from the dApp:** QWallet refuses them with a clear message.

<!-- IMAGE 3: replace this block with ![Approving a dApp transaction](./images/qwallet-approve.png) -->
> 📷 **Image placeholder 3: approving a dApp transaction.** The QWallet approval window listing each step of a transaction, with Reject and Approve. Suggested file: `qwallet-approve.png`

---

## Proven on Solana mainnet

QWallet by BB84 has been tested on Solana mainnet. Every transaction below was signed with a Falcon-512 post-quantum signature and verified on-chain by our qpt program. The owner didn't need an Ed25519 signature for any of them; the relayer signs only as the fee payer.

| Test | Transaction |
|---|---|
| First quantum transaction | [4vHfwm56…](https://explorer.solana.com/tx/4vHfwm56aGDC3nd4AhLd1BR4Gy36HaB8DzTPX7Kmu9WaatYoZmaCXwd7oTucTvMTSp3qxs63uz7oB2WXFgNJzynb) |
| Through the public relayer | [2DbUuB5A…](https://explorer.solana.com/tx/2DbUuB5AGFizwwAo26xb8edkEyvA6LPbYRTyrbwYnw4oZKuAHUWz1PB2hjJW2jdDEHomGUd2oWLdM2jMhvcTkmFs) |
| Send SOL | [3kGZRtvd…](https://explorer.solana.com/tx/3kGZRtvdXhEqKzjrDDmM3ZDVyaBTizx9j33RStWFBe62Yhfv9jeMfSobSPyfhu1Whhpa5w6br68CiJJGVbByZoiC) |
| Swap (Raydium) | [NzR6XvtS…](https://explorer.solana.com/tx/NzR6XvtSJ3kSipipnrGGbLLQX7JA2jkxTxCnsdnb5JioBw42PfngJhik9WVdm4xXASbG9Sz4UqKakBZ27ZuvnYk) |
| Create token | [55ywb15i…](https://explorer.solana.com/tx/55ywb15iXNqtc3aHswDWpaVTHgEBheYQKNou3n34vhfGsv4KDCmxR9j5aFYd6iwTRufL3V3uA1Fomx9xxRmQGdhT) |
| Mint | [ijUDS2wQ…](https://explorer.solana.com/tx/ijUDS2wQRH3Nv2rjQPQfRJHFtvjcywkGZ9smURa7VdKHz9UdoRWxPv7wzMEnQ3y9ymLCtKJY7m6JXE3TUmUVizF) |
| Burn | [6266gVYs…](https://explorer.solana.com/tx/6266gVYsKreHEgohWaFxDT7CRpSxx4gNNthEnTPyRBuqDGEd2jnfLoaBzP8KzqAG7cZcYB8cjNSYK6idx1SAA8c6) |
| Send token | [4V3fGb8n…](https://explorer.solana.com/tx/4V3fGb8ntZ2sfwsG7652tkW6LjSpiq24ozVSFVECtSjVuK6MBhUt5UUwKw2B4V7yM18wQ5QnYk3qYrwPb4NJkrC3) |

**Verify it yourself:** open any transaction and look for `qpt entry #119: ran N instruction(s) (Falcon)` in its logs.

**Quantum wallet:** [`HiFGFuXdC27DmZqyFWNR3qhkx6mwR8nW9u91GHWd4CVH`](https://explorer.solana.com/address/HiFGFuXdC27DmZqyFWNR3qhkx6mwR8nW9u91GHWd4CVH)

**Coming soon on release:** interact with dApps and Solana programs on mainnet with QWallet by BB84.

---

## Get started

1. **Install.** Download QWallet and unzip it. Get it from the repository's [Releases](../../../releases), or build it from source (see the [README](../README.md)).
   - Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose the unzipped folder.
   - Pin QWallet from the puzzle-piece menu.
2. **Set a password.** It encrypts your keys in this browser. There's no way to recover it, so keep it safe.
3. **Create your wallet.** Choose a quantum computer or the free seed pool.
4. **Fund the setup key.** Send about 0.02 SOL to the owner key QWallet shows you. Registering your key on Solana costs about 0.0087 SOL, kept as rent.
5. **Register.** Press **Register**, then **Add** to move SOL into your quantum wallet.
6. **Back up.** In Settings → Backup, download your encrypted backup.
7. **Optional: switch on Q-Day.** From then on, only your Falcon key can move your funds. This can't be undone.

Then try a tiny swap with the **Swap** button, for example 0.001 SOL to USDC.

---

## Good to know

- **Two keys.**
  - **Owner key:** a normal Solana key QWallet uses for setup. You can export it from Settings.
  - **Falcon-512 key:** controls your quantum wallet.

  Until you switch on Q-Day, the owner key can also move your quantum wallet's funds, so never share it.
- **No seed phrase.** Your keys live in your browser, encrypted with your password. Your backup file is your recovery: without it, losing your browser data means losing your wallet.
- **Fees.** A relayer pays the network fee and is repaid in the same transaction, a fraction of a cent per action. You don't need a separate fee wallet.
- **Not all of Solana is quantum-safe yet.** QWallet protects what's in your quantum wallet. Solana's own transaction fees and validator votes still use Ed25519 today, and QWallet's on-chain program can still be upgraded with an Ed25519 key. That's being worked on.
- **Experimental.** QWallet hasn't been audited. Use amounts you're comfortable losing.

---

## FAQ

**Can I import my quantum wallet into Phantom?**
No. The quantum wallet has no private key, only your Falcon-512 key controls it, and other wallets don't support Falcon yet. You *can* import the owner key.

**A dApp won't connect. What do I do?**
Connecting to dApp websites is still in progress (see [Works with dApps](#works-with-dapps)). Open QWallet and press the **Console** icon, next to the lock. It shows what's missing, usually an unfinished setup, and every dApp request with its error. Meanwhile, the built-in Swap uses the protocols' APIs directly and works.

**Is my quantum wallet address different from a normal Solana address?**
It looks the same and can receive SOL and tokens from anyone. The difference is that no private key exists for it.

**What is Q-Day?**
The day a quantum computer can break today's Solana keys. QWallet's Q-Day switch locks your funds so only your post-quantum key can move them.

---

## Links

- Website: [www.bb84.sh](https://www.bb84.sh)
- QWallet relayer: [relayerqwallet.bb84.fun](https://relayerqwallet.bb84.fun)
- bb84 Quantum Gateway: [gateway.bb84.fun](https://gateway.bb84.fun)

## Credits

- **Icons:** [Lucide](https://lucide.dev) (ISC License).
- **Fonts:** Geist and JetBrains Mono (SIL Open Font License 1.1).
- **Solana logo:** a trademark of the Solana Foundation, shown only to identify SOL. QWallet isn't affiliated with or endorsed by the Solana Foundation.
- **Falcon-512:** falcon-rust (MIT) in the browser, solana-falcon512 by blueshift (MIT) on-chain.

The full list of open-source software is in the wallet under **Settings → About and credits**.
