// Mainnet smoke test, with REAL SOL. Run only after:
//   - keys/mainnet-relayer.json and keys/mainnet-test-owner.json are funded (scripts/setup-mainnet.mjs prints them)
//   - the seed pool's receipt is recorded on mainnet (record-receipt.mjs in bb84project)
//   - the mainnet relayer runs: NETWORK=mainnet node relayer/server.mjs
// Then: node test/mainnet-smoke.mjs
//
// Registers one test account (once per owner key; its Falcon key is kept in keys/mainnet-test-falcon.json),
// moves 0.002 SOL into its smart wallet, then has a "dApp" send 0.0005 SOL + a memo back to the owner
// through qwallet's wrap + relayer. Spends about 0.009 SOL of rent (the entry account) plus fees.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { loadFalcon } from "../lib/falcon.js";
import { NETWORKS } from "../lib/networks.js";
import { walletCore } from "../lib/wallet.js";

const root = new URL("..", import.meta.url).pathname;
await loadFalcon(async () => readFileSync(`${root}wasm/falcon512.wasm`));
const net = NETWORKS.mainnet;
const conn = new Connection(process.env.RPC_URL ?? net.upstreamRpc ?? net.rpc, "confirmed");
const w = walletCore({ net, connection: conn });
const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${root}keys/mainnet-test-owner.json`, "utf8"))));
const info = await w.info();
const relayer = new PublicKey(info.relayer);
const sol = (l) => `${l / LAMPORTS_PER_SOL} SOL`;

if (!info.receiptReady) throw new Error(`receipt ${info.receipt} isn't recorded on mainnet yet`);
const ownerLamports = await conn.getBalance(owner.publicKey);
const relayerLamports = await conn.getBalance(relayer);
console.log(`owner ${owner.publicKey.toBase58()} ${sol(ownerLamports)}, relayer ${relayer.toBase58()} ${sol(relayerLamports)}`);
if (relayerLamports < 0.005 * LAMPORTS_PER_SOL) throw new Error("fund the relayer first (0.05 SOL suggested)");

// Falcon key: one per owner key, kept so reruns reuse the same registered entry.
const falconPath = `${root}keys/mainnet-test-falcon.json`;
let falcon;
if (existsSync(falconPath)) {
  const f = JSON.parse(readFileSync(falconPath, "utf8"));
  falcon = { ...f, signingKey: Uint8Array.from(f.signingKey), verifyingKey: Uint8Array.from(f.verifyingKey) };
} else {
  falcon = await w.newFalconKey();
  writeFileSync(falconPath, JSON.stringify({ ...falcon, signingKey: [...falcon.signingKey], verifyingKey: [...falcon.verifyingKey] }), { mode: 0o600, flag: "wx" });
  console.log(`new Falcon key from mainnet pool chunk #${falcon.chunkIndex} (${falcon.source}) + 32 local random bytes`);
}

let st = await w.status(owner.publicKey);
if (!st.registered) {
  if (ownerLamports < 0.012 * LAMPORTS_PER_SOL) throw new Error("fund the test owner first (0.03 SOL suggested)");
  const sig = await w.sendOwner(owner, [w.registerIx(owner.publicKey, falcon.verifyingKey, falcon.receipt)]);
  console.log(`registered: ${net.explorer(sig)}`);
}
if (st.walletLamports < 0.001 * LAMPORTS_PER_SOL) {
  const sig = await w.sendOwner(owner, [SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: st.smartWallet, lamports: 0.002 * LAMPORTS_PER_SOL })]);
  console.log(`funded the smart wallet: ${net.explorer(sig)}`);
}
st = await w.status(owner.publicKey);
console.log(`entry #${st.index} ${st.entry.toBase58()}, smart wallet ${st.smartWallet.toBase58()} ${sol(st.walletLamports)}, Q-Day ${st.qday ? "on" : "off"}`);

// A dApp's ordinary transaction for the smart wallet: 0.0005 SOL back to the owner + a memo it signs.
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const { blockhash } = await conn.getLatestBlockhash();
const dappTx = new Transaction({ feePayer: st.smartWallet, recentBlockhash: blockhash }).add(
  SystemProgram.transfer({ fromPubkey: st.smartWallet, toPubkey: owner.publicKey, lamports: 500_000 }),
  new TransactionInstruction({ programId: MEMO, keys: [{ pubkey: st.smartWallet, isSigner: true, isWritable: false }], data: Buffer.from("qwallet mainnet test: Falcon-512 smart account") }),
).serialize({ requireAllSignatures: false, verifySignatures: false });

const relayerBefore = await conn.getBalance(relayer);
const plan = await w.plan(dappTx, owner.publicKey);
const r = await w.signAndRelay(plan, { owner: owner.publicKey, signingKey: falcon.signingKey });
const relayerAfter = await conn.getBalance(relayer);
console.log(`execute_pq on mainnet: ${r.units} CU (limit ${r.unitLimit}), ${r.bytes} bytes, ${r.format}, priority ${plan.unitPrice} µlamports/CU`);
console.log(`  ${r.explorer}`);
console.log(`relayer net ${relayerAfter - relayerBefore} lamports (repaid in the same transaction)`);
