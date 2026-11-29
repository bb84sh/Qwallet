// Mainnet proof that a real dApp transaction runs inside QWallet's Falcon wrapper, WITHOUT executing it:
//   1. tops the test quantum wallet up from its owner key if it can't cover the swap (stays in the user's wallet)
//   2. gets a swap built by the dApp's API for the quantum wallet (Raydium by default)
//   3. Falcon-signs it and asks the relayer for a signed wrapper in "sign" mode: the relayer simulates first
//      and refuses if anything fails; it may add the accounts to its lookup table (rent it can recover)
//   4. simulates the returned transaction with signature checks, prints compute units and logs. Never sends it.
//   RELAYER=http://127.0.0.1:8788 node test/dapp-simulate.mjs [raydium|jupiter-usdt]
import { readFileSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import { loadFalcon } from "../lib/falcon.js";
import { NETWORKS } from "../lib/networks.js";
import { walletCore } from "../lib/wallet.js";

const root = new URL("..", import.meta.url).pathname;
await loadFalcon(async () => readFileSync(`${root}wasm/falcon512.wasm`));
const net = NETWORKS.mainnet;
const conn = new Connection(process.env.RPC_URL ?? net.upstreamRpc, "confirmed");
const w = walletCore({ net, connection: conn, relayerUrl: process.env.RELAYER ?? "http://127.0.0.1:8788" });
const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${root}keys/mainnet-test-owner.json`, "utf8"))));
const falcon = JSON.parse(readFileSync(`${root}keys/mainnet-test-falcon.json`, "utf8"));
const { smartWallet } = w.addresses(owner.publicKey);
const SOL = "So11111111111111111111111111111111111111112", USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const getJson = async (url, init) => { const r = await fetch(url, init); const t = await r.text(); if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 200)}`); return JSON.parse(t); };

// 1. enough SOL in the quantum wallet for the swap and its new token accounts
const NEED = 0.008 * LAMPORTS_PER_SOL;
const have = await conn.getBalance(smartWallet);
if (have < NEED) {
  const sig = await w.sendOwner(owner, [SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: smartWallet, lamports: 0.01 * LAMPORTS_PER_SOL })]);
  console.log(`topped up the quantum wallet with 0.01 SOL from its owner key: ${net.explorer(sig)}`);
}

// 2. the dApp's transaction, built for the quantum wallet
const which = process.argv[2] ?? "raydium";
let dappTx, label;
if (which === "raydium") {
  const base = "https://transaction-v1.raydium.io";
  const quote = await getJson(`${base}/compute/swap-base-in?inputMint=${SOL}&outputMint=${USDC}&amount=1000000&slippageBps=100&txVersion=V0`);
  const tx = await getJson(`${base}/transaction/swap-base-in`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ computeUnitPriceMicroLamports: "10000", swapResponse: quote, txVersion: "V0", wallet: smartWallet.toBase58(), wrapSol: true, unwrapSol: false }) });
  dappTx = Buffer.from(tx.data[tx.data.length - 1].transaction, "base64");
  label = `Raydium swap 0.001 SOL → USDC (${tx.data.length} transaction)`;
} else throw new Error(`unknown case ${which}`);
console.log(`${label}: ${dappTx.length} bytes as built by the dApp for ${smartWallet.toBase58()}`);

// 3. wrap + Falcon-sign; the relayer simulates before it signs, and refuses on any failure
const plan = await w.plan(dappTx, owner.publicKey);
let r;
try {
  r = await w.signAndRelay(plan, { owner: owner.publicKey, signingKey: Uint8Array.from(falcon.signingKey), mode: "sign" });
} catch (e) {
  console.log(`relayer refused: ${e.code} ${e.message}`);
  for (const l of e.logs ?? []) console.log(`  ${l}`);
  process.exit(1);
}
console.log(`relayer: simulation passed, signed wrapper ${r.bytes} bytes (${r.format}), ${r.units} CU`);

// 4. simulate the exact signed transaction once more, with signature checks; it is NOT sent
const tx = VersionedTransaction.deserialize(Buffer.from(r.transaction, "base64"));
const sim = await conn.simulateTransaction(tx, { sigVerify: true, replaceRecentBlockhash: false, commitment: "confirmed" });
console.log(`simulation: err ${JSON.stringify(sim.value.err)}, ${sim.value.unitsConsumed} CU`);
for (const l of sim.value.logs ?? []) if (/invoke \[|qpt entry|Program log: (Instruction|swap|Swap)|consumed|failed|error/i.test(l)) console.log(`  ${l.slice(0, 150)}`);
console.log("not sent: this was a simulation");
