# QWallet mainnet tests

Solana mainnet, 2026-11-15 to 2026-11-29. The test accounts are fresh keys made for these tests:
- **Test owner key:** `F9ivJtjrb9EekscG6kJKKa9U4nFsp2GQW94espGPsgpk`
- **Quantum wallet:** `HiFGFuXdC27DmZqyFWNR3qhkx6mwR8nW9u91GHWd4CVH` (qpt entry #119)
- **Relayer:** `BCmY9QiH9kvqjyk6hmkqCFN43HiTVm78Jp4NcuTz5R5L`

"Falcon" below means qpt `execute_pq` checked a Falcon-512 signature on-chain. Its log line reads `qpt entry #119: ran N instruction(s) (Falcon)`.

## Real transactions

| # | Date (UTC) | Test | Signed by | CU | Transaction |
|---|---|---|---|---|---|
| 1 | 11-15 | qproof receipt for the seed pool (LocalSimulator) | qproof relayer | — | [569LKeqN…](https://explorer.solana.com/tx/569LKeqNf64i3C3mYk4WuWSpRtpx2nE6SP47VJZFaz47S9Bdof51QXcfF7q2jom5UC7hYraFomCybGYMgZntHCPv) |
| 2 | 11-15 | Register the Falcon key (entry #119) | owner key | — | [2DvpymyT…](https://explorer.solana.com/tx/2DvpymyTZjP2upwTHij93Kn9Kf8Wd39JZhohSKEJQnvssWN3Df4bAorCsAeA18FytGxkBgNG4AD5AM4PfXDAqGg1) |
| 3 | 11-15 | Owner key → quantum wallet, 0.002 SOL | owner key | — | [YqRQFhME…](https://explorer.solana.com/tx/YqRQFhMEo9y1ExPm2XD4u2VTSJFedkh1hCuwkBxg2BaaCuHNrtwPnwxVPQrKTDJTaot7NDDBddYdk6betd7ocbV) |
| 4 | 11-15 | First wrapped transaction: 0.0005 SOL + memo, relayer pays (Node test) | **Falcon** | 349,557 | [4vHfwm56…](https://explorer.solana.com/tx/4vHfwm56aGDC3nd4AhLd1BR4Gy36HaB8DzTPX7Kmu9WaatYoZmaCXwd7oTucTvMTSp3qxs63uz7oB2WXFgNJzynb) |
| 5 | 11-15 | Same, through the public HTTPS relayer (relayerqwallet.bb84.fun) | **Falcon** | 339,692 | [2DbUuB5A…](https://explorer.solana.com/tx/2DbUuB5AGFizwwAo26xb8edkEyvA6LPbYRTyrbwYnw4oZKuAHUWz1PB2hjJW2jdDEHomGUd2oWLdM2jMhvcTkmFs) |
| 6 | 11-15 | Owner key → quantum wallet, 0.01 SOL (for the swap test) | owner key | — | [CtNE85AY…](https://explorer.solana.com/tx/CtNE85AYCv9f5hHmiBtuvKr99wHYfmP7f7HBJbX8ziYnLReRiZ8HoTFdgRJqN7kwxZJUbQqcpYp5CsMZnAExT5i) |
| 7 | 11-15 | Relayer creates its address lookup table | relayer | — | [2DYdeRwf…](https://explorer.solana.com/tx/2DYdeRwfjuFfBZ7gSxoVQLZpmFXUxD66XWwD2bDW6JA3Ss4zQ6x2P1bCDEJniRfWQp7GMbK5AnKWnf3akBiWbRTB) |
| 8 | 11-15 | Relayer extends the lookup table | relayer | — | [41qmvR4S…](https://explorer.solana.com/tx/41qmvR4SMjp4HUVf3EpMS3bWfhYY6ZR7gKaM5L4zDcf3y14BB8udG8uCSYaJfoeeoCKKrQ5YC9P9rQMPejPh7Eqi) |
| 9 | 11-16 | Extension "Add SOL": owner key → quantum wallet, 0.04 SOL | owner key | — | [DPb4zgip…](https://explorer.solana.com/tx/DPb4zgipCjurf49p9RV5k968hLFzuKg7SfApyX9YzRknQiJWYMH4hoM9e818ipLWCGdbUnv2roPauQg71wsF15D) |
| 10 | 11-16 | Extension **Send** 0.001 SOL | **Falcon** | 315,637 | [3kGZRtvd…](https://explorer.solana.com/tx/3kGZRtvdXhEqKzjrDDmM3ZDVyaBTizx9j33RStWFBe62Yhfv9jeMfSobSPyfhu1Whhpa5w6br68CiJJGVbByZoiC) |
| 11 | 11-16 | Extension **Swap** 0.001 SOL → 0.0709 USDC (Raydium) | **Falcon** | 531,060 | [NzR6XvtS…](https://explorer.solana.com/tx/NzR6XvtSJ3kSipipnrGGbLLQX7JA2jkxTxCnsdnb5JioBw42PfngJhik9WVdm4xXASbG9Sz4UqKakBZ27ZuvnYk) |
| 12 | 11-16 | Extension **Create token** QBIT, 1,000 ([mint 3KvPWmaL…](https://explorer.solana.com/address/3KvPWmaLvdcAKYxxjb5gexXKnqtBFUj9jrknoQsL14x1)) | **Falcon** | 327,968 | [55ywb15i…](https://explorer.solana.com/tx/55ywb15iXNqtc3aHswDWpaVTHgEBheYQKNou3n34vhfGsv4KDCmxR9j5aFYd6iwTRufL3V3uA1Fomx9xxRmQGdhT) |
| 13 | 11-16 | Extension **Mint more**: 500 QBIT | **Falcon** | 323,985 | [ijUDS2wQ…](https://explorer.solana.com/tx/ijUDS2wQRH3Nv2rjQPQfRJHFtvjcywkGZ9smURa7VdKHz9UdoRWxPv7wzMEnQ3y9ymLCtKJY7m6JXE3TUmUVizF) |
| 14 | 11-16 | Extension **Burn**: 100 QBIT | **Falcon** | 306,628 | [6266gVYs…](https://explorer.solana.com/tx/6266gVYsKreHEgohWaFxDT7CRpSxx4gNNthEnTPyRBuqDGEd2jnfLoaBzP8KzqAG7cZcYB8cjNSYK6idx1SAA8c6) |
| 15 | 11-16 | Extension **Send token**: 10 QBIT, creates the recipient's token account | **Falcon** | 334,256 | [4V3fGb8n…](https://explorer.solana.com/tx/4V3fGb8ntZ2sfwsG7652tkW6LjSpiq24ozVSFVECtSjVuK6MBhUt5UUwKw2B4V7yM18wQ5QnYk3qYrwPb4NJkrC3) |

## First users (2026-11-29)

Wallets made by users with the release extension, from the QWallet mainnet seed pool:
- **Created:** 3, with pool chunks #1, #2 and #3 handed out.
- **Registered:** 1, as qpt entry #120 at 17:18 UTC, with the pool's receipt `87UDQw5A…`.

What the first users ran into, and what changed:
- **Connect refused with an unclear message.** The account wasn't registered yet. dApps now get the missing step, QWallet opens its setup window, and there's a Console.
- **Register greyed out at exactly 0.01 SOL.** The button now uses the real cost, 0.00871 SOL.
- **"Clean up" showed raw HTML.** It failed because there was nothing to clean, and its error handling broke the button. The feature was removed and the error handling fixed.

## Simulated on mainnet (nothing landed)

| Test | Result |
|---|---|
| Raydium swap 0.001 SOL → USDC, through the relayer's sign-only mode | Passed: 447,400 CU, 1,163 bytes; CPI depth 4 of 4 allowed |
| Extension **Stake** 0.01 SOL | Refused in simulation: stake error 12 (`InsufficientDelegation`). Mainnet's minimum stake is 1 SOL; the wallet now checks this before signing |

## Read-only checks on mainnet

| Test | Result |
|---|---|
| Mainnet qpt binary | Has `execute` / `execute_pq` / `authorize_pq`. Upgrade authority is an Ed25519 key (`7fkV…`) |
| qpt and qproof state | 119 entries before ours; 3 Qpu receipts; qproof relayer `ATLWa4…` |
| Release extension on mainnet ([test/mainnet-ui-check.mjs](../test/mainnet-ui-check.mjs)) | Wallet, Receive, Activity and Settings show real data |
| Public RPC from an extension | `api.mainnet-beta` answers 403 to extension origins, so the relayer's `/api/rpc` proxy was added |
| QPU choice ([test/mainnet-qpu-ui-check.mjs](../test/mainnet-qpu-ui-check.mjs)) | Live gateway backends: Rigetti Cepheus at 1.0632 USDC; IQM Garnet and Emerald offline |
| Swap review and validators ([test/mainnet-swap-ui-check.mjs](../test/mainnet-swap-ui-check.mjs)) | Raydium route at 1,217 of 1,232 bytes; top 25 validators listed |
| dApp transaction sizes ([test/dapp-compat.mjs](../test/dapp-compat.mjs)) | Raydium and some Jupiter routes fit; jup.ag's default SOL→USDC is 4–17 bytes over |

## Not tested on mainnet yet

| Test | Why not |
|---|---|
| Staking (stake, unstake, withdraw) | Needs at least 1.003 SOL in the quantum wallet |
| Clean up empty token accounts | Removed from the wallet on 2026-11-29: no empty account existed (Raydium closes its wSOL account), so it only showed an error |
| QPU-seeded wallet (real Rigetti run) | Needs about 1.1 USDC in an owner key, and a go-ahead for the real QPU run |
| Q-Day switch | Irreversible; not requested |
| Connecting the extension to a real dApp website | The test dApp runs on the local chain only |
| `signTransaction` mode, backup restore | Tested on the local chain only |
| A Jupiter swap | Default routes don't fit yet; a prepaid fee balance would fix that |

## Rerun

With your own funded keys in `keys/` (see [development.md](development.md)):
- `node test/mainnet-smoke.mjs`: register (once) and one wrapped transfer.
- `node test/mainnet-actions.mjs`: the extension run above (send, swap, token, mint, burn, send token, clean up, stake). Uses real SOL.
- `node test/dapp-simulate.mjs raydium [--send]`.
