// qpt client core, shared by the relayer service (Node) and the wallet page (browser): PDAs,
// instruction builders and the exact messages the Falcon key signs. Mirrors programs/qpt.
//
// `cfg` is falcon/lib/config.json (written by falcon/lib/config.mjs from the Anchor IDLs).
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { sha256 } from "@noble/hashes/sha256";
import { Buffer } from "buffer";

export const EXECUTE_TAG = "bb84-qpt-execute-v1";
export const AUTHORIZE_TAG = "bb84-qpt-authorize-v1";
export const KEYGEN_DOMAIN = "bb84-qpt-keygen-v1";
export const PQ_MEMO_DOMAIN = "bb84-pq-memo-v1";
export const EXECUTE_TTL_SLOTS = 150; // ~1 minute
export const PQ_COMPUTE_UNITS = 450_000; // blueshift build: ~300-330k per Falcon check
export const MEMO_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

const enc = new TextEncoder();
export const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
export const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
export const hash = (...parts) => Buffer.from(sha256(Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(enc.encode(p)) : Buffer.from(p))))));
const w = (pubkey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey, isSigner = false) => ({ pubkey, isSigner, isWritable: false });

export function client(cfg) {
  const QPT = new PublicKey(cfg.qpt.address);
  const QPROOF = new PublicKey(cfg.qproof.address);
  const PQ_MEMO = new PublicKey(cfg.pqMemo.address);
  const ix = (program, name, keys, data = Buffer.alloc(0)) => new TransactionInstruction({
    programId: new PublicKey(program.address),
    keys,
    data: Buffer.concat([Buffer.from(program.instructions[name]), data]),
  });

  const table = () => PublicKey.findProgramAddressSync([Buffer.from("table")], QPT)[0];
  const entry = (owner) => PublicKey.findProgramAddressSync([Buffer.from("entry"), owner.toBuffer()], QPT)[0];
  const wallet = (entryKey) => PublicKey.findProgramAddressSync([Buffer.from("wallet"), entryKey.toBuffer()], QPT)[0];
  const receipt = (jobId) => PublicKey.findProgramAddressSync([Buffer.from("receipt"), hash(jobId)], QPROOF)[0];
  const memoAuthority = () => PublicKey.findProgramAddressSync([Buffer.from("authority")], PQ_MEMO)[0];

  // Entry: 8 discriminator | owner 32 | index 8 | key (cfg.qpt.keyLen) | receipt 32 | slot 8 | qday 1 | nonce 8 | bump 1
  function decodeEntry(data) {
    data = Buffer.from(data);
    let o = 8;
    const owner = new PublicKey(data.subarray(o, (o += 32)));
    const index = Number(data.readBigUInt64LE(o)); o += 8;
    o += cfg.qpt.keyLen;
    const receiptKey = new PublicKey(data.subarray(o, (o += 32)));
    const registeredSlot = Number(data.readBigUInt64LE(o)); o += 8;
    const qday = data[o] === 1; o += 1;
    const nonce = data.readBigUInt64LE(o);
    return { owner, index, receipt: receiptKey, registeredSlot, qday, nonce };
  }

  // Mirrors qpt::execute::instructions_hash.
  function instructionsHash(ixs) {
    const parts = [u32(ixs.length)];
    for (const i of ixs) {
      parts.push(i.programId.toBuffer(), u32(i.keys.length));
      for (const k of i.keys) parts.push(k.pubkey.toBuffer(), Buffer.from([(k.isSigner ? 1 : 0) | (k.isWritable ? 2 : 0)]));
      parts.push(u32(i.data.length), Buffer.from(i.data));
    }
    return hash(Buffer.concat(parts));
  }

  // EXECUTE_TAG || qpt || entry || nonce || expiry slot || instructions hash (131 bytes).
  const executeMessage = (entryKey, nonce, expiresAtSlot, ixs) => Buffer.concat([
    Buffer.from(EXECUTE_TAG), QPT.toBuffer(), entryKey.toBuffer(), u64(nonce), u64(expiresAtSlot), instructionsHash(ixs),
  ]);

  // AUTHORIZE_TAG || qpt || entry || nonce || expiry slot || authority || payload hash (165 bytes).
  const authorizeMessage = (entryKey, nonce, expiresAtSlot, authority, payloadHash) => Buffer.concat([
    Buffer.from(AUTHORIZE_TAG), QPT.toBuffer(), entryKey.toBuffer(), u64(nonce), u64(expiresAtSlot), authority.toBuffer(), Buffer.from(payloadHash),
  ]);

  // qpt's compact instructions (Borsh Vec<PqInstruction>): account indices into [smart wallet, remaining...].
  function compile(smartWallet, ixs) {
    const remaining = [];
    const index = (pubkey, writable) => {
      if (pubkey.equals(smartWallet)) return 0;
      const i = remaining.findIndex((m) => m.pubkey.equals(pubkey));
      if (i >= 0) { remaining[i].isWritable ||= writable; return i + 1; }
      return remaining.push({ pubkey, isSigner: false, isWritable: writable });
    };
    const parts = [u32(ixs.length)];
    for (const i of ixs) {
      parts.push(Buffer.from([index(i.programId, false)]), u32(i.keys.length));
      for (const k of i.keys) parts.push(Buffer.from([index(k.pubkey, k.isWritable), k.isSigner ? 1 : 0, k.isWritable ? 1 : 0]));
      parts.push(u32(i.data.length), Buffer.from(i.data));
    }
    return { data: Buffer.concat(parts), remaining };
  }

  const computeLimit = () => ComputeBudgetProgram.setComputeUnitLimit({ units: PQ_COMPUTE_UNITS });

  return {
    QPT, QPROOF, PQ_MEMO, table, entry, wallet, receipt, memoAuthority, decodeEntry,
    instructionsHash, executeMessage, authorizeMessage, compile, computeLimit,

    register: (owner, falconPubkey, receiptKey) => ix(cfg.qpt, "register",
      [w(owner, true), w(table()), w(entry(owner)), r(receiptKey), r(SystemProgram.programId)],
      Buffer.concat([u32(falconPubkey.length), Buffer.from(falconPubkey)])),

    enableQday: (owner) => ix(cfg.qpt, "enable_qday", [r(owner, true), w(entry(owner))]),

    executePq(entryKey, signature, expiresAtSlot, ixs) {
      const smartWallet = wallet(entryKey);
      const { data, remaining } = compile(smartWallet, ixs);
      return ix(cfg.qpt, "execute_pq", [w(entryKey), w(smartWallet), ...remaining],
        Buffer.concat([u32(signature.length), Buffer.from(signature), u64(expiresAtSlot), data]));
    },

    memoPayload: (text) => hash(PQ_MEMO_DOMAIN, text),
    memoPost: (entryKey, signature, expiresAtSlot, text) => ix(cfg.pqMemo, "post",
      [w(entryKey), r(memoAuthority()), r(QPT)],
      Buffer.concat([u32(signature.length), Buffer.from(signature), u64(expiresAtSlot), u32(Buffer.byteLength(text)), Buffer.from(text)])),

    transfer: (from, to, lamports) => SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: BigInt(lamports) }),
    memo: (signer, text) => new TransactionInstruction({ programId: MEMO_ID, keys: [r(signer, true)], data: Buffer.from(text) }),
  };
}

// Instructions as JSON (relayer API) and back.
export const ixToJson = (i) => ({
  programId: i.programId.toBase58(),
  keys: i.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })),
  data: Buffer.from(i.data).toString("base64"),
});
export const ixFromJson = (j) => new TransactionInstruction({
  programId: new PublicKey(j.programId),
  keys: j.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: !!k.isSigner, isWritable: !!k.isWritable })),
  data: Buffer.from(j.data, "base64"),
});
