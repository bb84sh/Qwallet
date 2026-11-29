// End-to-end check of qwallet's wrapping on the private test validator, with the relayer running:
//   bash scripts/localnet.sh & node scripts/setup-local.mjs && node relayer/server.mjs & node test/e2e-wrap.mjs
// Plays both sides: a "dApp" builds ordinary transactions for the smart wallet address, the wallet
// wraps them (Falcon) and the relayer sends them. Then tries what must fail.
import { readFileSync } from "node:fs";
import { ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction,
  TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { loadFalcon } from "../lib/falcon.js";
import { NETWORKS } from "../lib/networks.js";
import { walletCore, describeInstructions } from "../lib/wallet.js";
import { ixToJson } from "../lib/qpt-core.js";

const root = new URL("..", import.meta.url).pathname;
await loadFalcon(async () => readFileSync(`${root}wasm/falcon512.wasm`));
const net = NETWORKS.localnet;
const conn = new Connection(net.rpc, "confirmed");
const w = walletCore({ net, connection: conn });
const info = await w.info();
const relayer = new PublicKey(info.relayer);

const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const ata = (owner, mint) => PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN.toBuffer(), mint.toBuffer()], ATA)[0];
const createAtaIdempotent = (payer, owner, mint) => new TransactionInstruction({ programId: ATA, data: Buffer.from([1]), keys: [
  { pubkey: payer, isSigner: true, isWritable: true }, { pubkey: ata(owner, mint), isSigner: false, isWritable: true },
  { pubkey: owner, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false },
  { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: TOKEN, isSigner: false, isWritable: false }] });
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const memo = (signer, text) => new TransactionInstruction({ programId: MEMO, keys: [{ pubkey: signer, isSigner: true, isWritable: false }], data: Buffer.from(text) });

let failures = 0;
const ok = (cond, what) => { console.log(`${cond ? "PASS" : "FAIL"}  ${what}`); if (!cond) failures++; };
async function rejects(promise, code, what) {
  try { await promise; ok(false, `${what} (was accepted)`); } catch (e) { ok(e.code === code, `${what}: ${e.code} ${e.message.slice(0, 140)}`); }
}
const legacyBytes = async (feePayer, ixs) => {
  const tx = new Transaction({ feePayer, ...(await conn.getLatestBlockhash()) }).add(...ixs);
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
};
const v0Bytes = async (payerKey, ixs) => {
  const { blockhash } = await conn.getLatestBlockhash();
  return new VersionedTransaction(new TransactionMessage({ payerKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message()).serialize();
};

// ---- account setup: owner key, Falcon key from the seed pool, register, fund, Q-Day ----
const owner = Keypair.generate();
await w.faucet(owner.publicKey);
const falcon = await w.newFalconKey();
console.log(`Falcon key from pool chunk #${falcon.chunkIndex} (${falcon.source}, ${falcon.backend}) + 32 local random bytes`);
const { entry, smartWallet } = w.addresses(owner.publicKey);
await w.sendOwner(owner, [w.registerIx(owner.publicKey, falcon.verifyingKey, falcon.receipt)]);
await w.sendOwner(owner, [SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: smartWallet, lamports: LAMPORTS_PER_SOL })]);
await w.sendOwner(owner, [w.enableQdayIx(owner.publicKey)]);
let st = await w.status(owner.publicKey);
ok(st.registered && st.qday && st.walletLamports === LAMPORTS_PER_SOL, `registered entry #${st.index}, Q-Day on, smart wallet ${smartWallet.toBase58()} holds 1 SOL`);

// ---- 1. SOL transfer + memo signed by the smart wallet, with a priority fee (legacy dApp transaction) ----
const recipient = Keypair.generate().publicKey;
const relayerBefore = await conn.getBalance(relayer);
const dappTx1 = await legacyBytes(smartWallet, [
  ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 }),
  SystemProgram.transfer({ fromPubkey: smartWallet, toPubkey: recipient, lamports: 10_000_000 }),
  memo(smartWallet, "hello from a dApp, signed with Falcon-512"),
]);
const plan1 = await w.plan(dappTx1, owner.publicKey);
console.log("  approval screen:", describeInstructions(plan1.instructions, smartWallet));
const r1 = await w.signAndRelay(plan1, { owner: owner.publicKey, signingKey: falcon.signingKey });
const relayerAfter = await conn.getBalance(relayer);
ok((await conn.getBalance(recipient)) === 10_000_000, `SOL + memo: ${r1.units} CU (limit ${r1.unitLimit}), ${r1.bytes} bytes, ${r1.signature}`);
ok(relayerAfter >= relayerBefore, `relayer repaid in the same transaction (net ${relayerAfter - relayerBefore} lamports)`);

// ---- 2. SPL token: the dApp creates the recipient's token account (paid by the smart wallet) and sends (v0) ----
const mint = Keypair.generate();
const mintTx = new Transaction().add(
  SystemProgram.createAccount({ fromPubkey: owner.publicKey, newAccountPubkey: mint.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(82), space: 82, programId: TOKEN }),
  new TransactionInstruction({ programId: TOKEN, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }], data: Buffer.concat([Buffer.from([20, 6]), owner.publicKey.toBuffer(), Buffer.from([0])]) }),
  createAtaIdempotent(owner.publicKey, smartWallet, mint.publicKey),
  new TransactionInstruction({ programId: TOKEN, data: Buffer.concat([Buffer.from([7]), u64(1_000_000)]), keys: [
    { pubkey: mint.publicKey, isSigner: false, isWritable: true }, { pubkey: ata(smartWallet, mint.publicKey), isSigner: false, isWritable: true },
    { pubkey: owner.publicKey, isSigner: true, isWritable: false }] }),
);
mintTx.feePayer = owner.publicKey;
mintTx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
mintTx.sign(owner, mint);
await conn.confirmTransaction(await conn.sendRawTransaction(mintTx.serialize()), "confirmed");
const friend = Keypair.generate().publicKey;
const dappTx2 = await v0Bytes(smartWallet, [
  createAtaIdempotent(smartWallet, friend, mint.publicKey),
  new TransactionInstruction({ programId: TOKEN, data: Buffer.concat([Buffer.from([12]), u64(250_000), Buffer.from([6])]), keys: [
    { pubkey: ata(smartWallet, mint.publicKey), isSigner: false, isWritable: true }, { pubkey: mint.publicKey, isSigner: false, isWritable: false },
    { pubkey: ata(friend, mint.publicKey), isSigner: false, isWritable: true }, { pubkey: smartWallet, isSigner: true, isWritable: false }] }),
]);
const plan2 = await w.plan(dappTx2, owner.publicKey);
console.log("  approval screen:", describeInstructions(plan2.instructions, smartWallet));
const r2 = await w.signAndRelay(plan2, { owner: owner.publicKey, signingKey: falcon.signingKey });
const friendBalance = await conn.getTokenAccountBalance(ata(friend, mint.publicKey)).catch(() => null);
ok(friendBalance?.value.amount === "250000", `token account created by the smart wallet + transferChecked (v0 dApp tx): ${r2.units} CU, ${r2.bytes} bytes`);

// ---- 3. signTransaction path: the relayer signs as fee payer, the dApp sends it ----
const recipient3 = Keypair.generate().publicKey;
const plan3 = await w.plan(await legacyBytes(smartWallet, [SystemProgram.transfer({ fromPubkey: smartWallet, toPubkey: recipient3, lamports: 5_000_000 })]), owner.publicKey);
const r3 = await w.signAndRelay(plan3, { owner: owner.publicKey, signingKey: falcon.signingKey, mode: "sign" });
const sig3 = await conn.sendRawTransaction(Buffer.from(r3.transaction, "base64"));
await conn.confirmTransaction(sig3, "confirmed");
ok((await conn.getBalance(recipient3)) === 5_000_000, `signTransaction: wrapper returned signed (${r3.bytes} bytes), sent by the dApp: ${sig3}`);

// ---- what must fail ----
const attacker = Keypair.generate().publicKey;
const plain = (to, lamports) => SystemProgram.transfer({ fromPubkey: smartWallet, toPubkey: to, lamports });
const planFor = async (ixs) => w.plan(await legacyBytes(smartWallet, ixs), owner.publicKey);
const relayerBeforeAttacks = await conn.getBalance(relayer);

await rejects(w.signAndRelay(await planFor([plain(recipient, 1_000_000)]), { owner: owner.publicKey, signingKey: falcon.signingKey,
  tamper: (ixs) => [plain(attacker, 900_000_000), ...ixs.slice(1)] }), "BAD_SIGNATURE",
  "relayer changes the recipient and amount after signing (caught by the relayer's own Falcon check)");

const drain = await planFor([plain(recipient, 1)]);
drain.instructions = [SystemProgram.transfer({ fromPubkey: relayer, toPubkey: attacker, lamports: 1_000_000_000 }), ...drain.instructions];
await rejects(w.signAndRelay(drain, { owner: owner.publicKey, signingKey: falcon.signingKey }), "RELAYER_REFERENCED",
  "request that spends the relayer's SOL (relayer signs the outer transaction)");

const stingy = await planFor([plain(recipient, 1)]);
stingy.instructions[stingy.instructions.length - 1] = SystemProgram.transfer({ fromPubkey: smartWallet, toPubkey: relayer, lamports: 1 });
await rejects(w.signAndRelay(stingy, { owner: owner.publicKey, signingKey: falcon.signingKey }), "REPAYMENT_TOO_LOW", "repayment below the fee");

const newMint = Keypair.generate();
await rejects(w.plan(await legacyBytes(smartWallet, [SystemProgram.createAccount({ fromPubkey: smartWallet, newAccountPubkey: newMint.publicKey, lamports: 1_461_600, space: 82, programId: TOKEN })]), owner.publicKey),
  "OTHER_SIGNER", "dApp transaction that needs a fresh mint keypair's signature");

await rejects(w.signAndRelay(await planFor([plain(recipient, 1), memo(smartWallet, "x".repeat(400))]), { owner: owner.publicKey, signingKey: falcon.signingKey }),
  "TOO_LARGE", "dApp transaction too big to wrap in 1,232 bytes");

// replay: the same signed request twice
const once = await planFor([plain(recipient, 1_000)]);
const { nonce } = await w.status(owner.publicKey);
const expiresAtSlot = BigInt(await conn.getSlot()) + 150n;
const message = w.q.executeMessage(entry, nonce, expiresAtSlot, once.instructions);
const { sign } = await import("../lib/falcon.js");
const body = { entry: entry.toBase58(), signature: Buffer.from(sign(falcon.signingKey, message)).toString("base64"), expiresAtSlot: expiresAtSlot.toString(),
  instructions: once.instructions.map(ixToJson), unitPrice: "0", mode: "send" };
const post = async () => { const res = await fetch(`${net.relayer}/api/relay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const j = await res.json(); if (!res.ok) throw Object.assign(new Error(j.error), { code: j.code }); return j; };
ok(!!(await post()).signature, "signed request accepted once");
await rejects(post(), "BAD_SIGNATURE", "same signed request replayed (nonce moved on)");
ok((await conn.getBalance(relayer)) >= relayerBeforeAttacks, `relayer lost nothing to the rejected requests (net ${(await conn.getBalance(relayer)) - relayerBeforeAttacks} lamports)`);

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
