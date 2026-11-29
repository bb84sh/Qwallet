// qwallet core: turn a transaction a dApp built for the smart wallet into a qpt `execute_pq` request
// signed with Falcon, and the relayer's checks on such a request. Runs in the extension and in Node.
//
// The dApp sees the smart wallet PDA as the user's address. It builds a normal transaction with that
// address as fee payer and signer. The wallet:
//   1. reads it back into instructions (resolving address lookup tables),
//   2. takes out the ComputeBudget instructions (the relayer sets the limit; the price is kept),
//   3. refuses it if anything other than the smart wallet must sign, or if it calls qpt itself,
//   4. appends a transfer from the smart wallet that repays the relayer's fee,
//   5. signs EXECUTE_TAG ‖ qpt ‖ entry ‖ nonce ‖ expiry ‖ sha256(instructions) with Falcon.
// The relayer rebuilds the same execute_pq instruction, checks the request, pays and sends.
import { AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { Buffer } from "buffer";

export const MAX_UNITS = 1_400_000;
export const DEFAULT_UNITS_PER_IX = 200_000;
export const BASE_FEE_LAMPORTS = 5_000; // per signature; the relayer is the only signer
export const MAX_LEGACY_BYTES = 1_232;

export class WrapError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Reads a dApp's serialized transaction (legacy or v0) back into instructions. */
export async function readDappTransaction(connection, bytes) {
  const tx = VersionedTransaction.deserialize(Uint8Array.from(bytes));
  const lookups = tx.message.addressTableLookups ?? [];
  const tables = await Promise.all(lookups.map(async (l) => {
    const { value } = await connection.getAddressLookupTable(l.accountKey);
    if (!value) throw new WrapError("LOOKUP_TABLE_MISSING", `address lookup table ${l.accountKey.toBase58()} not found`);
    return value;
  }));
  const message = TransactionMessage.decompile(tx.message, { addressLookupTableAccounts: tables });
  return { version: tx.version, feePayer: message.payerKey, instructions: message.instructions, lookupTables: tables.map((t) => t.key) };
}

/** Separates ComputeBudget instructions: the unit limit and price, heap size, and the rest. */
export function splitComputeBudget(instructions) {
  const out = { unitLimit: null, unitPrice: 0n, heapBytes: null, instructions: [] };
  for (const ix of instructions) {
    if (!ix.programId.equals(ComputeBudgetProgram.programId)) {
      out.instructions.push(ix);
      continue;
    }
    const d = Buffer.from(ix.data);
    if (d[0] === 1) out.heapBytes = d.readUInt32LE(1);
    else if (d[0] === 2) out.unitLimit = d.readUInt32LE(1);
    else if (d[0] === 3) out.unitPrice = d.readBigUInt64LE(1);
    // 4 (loaded accounts data size limit) is dropped: the wrapper loads more accounts than the dApp did
  }
  return out;
}

/** Throws a WrapError if qpt can't run these instructions for the smart wallet. */
export function checkWrappable(instructions, smartWallet, qptProgram) {
  if (instructions.length === 0) throw new WrapError("EMPTY", "the transaction has no instructions");
  const others = new Set();
  for (const ix of instructions) {
    if (ix.programId.equals(qptProgram)) throw new WrapError("CALLS_QPT", "the transaction calls qpt itself, which the smart account refuses");
    for (const k of ix.keys) if (k.isSigner && !k.pubkey.equals(smartWallet)) others.add(k.pubkey.toBase58());
  }
  if (others.size) {
    throw new WrapError("OTHER_SIGNER", `the dApp needs another signature (${[...others].join(", ")}); ` +
      "a quantum wallet can only sign for its own smart account");
  }
}

/** Lamports the relayer must get back: the base fee plus the priority fee at the highest unit limit. */
export const repayLamports = (unitPrice) => BigInt(BASE_FEE_LAMPORTS) + (BigInt(unitPrice) * BigInt(MAX_UNITS) + 999_999n) / 1_000_000n;

export const repayInstruction = (smartWallet, relayer, unitPrice) =>
  SystemProgram.transfer({ fromPubkey: smartWallet, toPubkey: relayer, lamports: repayLamports(unitPrice) });

/**
 * Everything the wallet needs from a dApp transaction before signing: the instructions to sign
 * (the dApp's, then the repayment), the price and heap size to forward, and the dApp's unit budget.
 */
export async function planWrap(connection, txBytes, { smartWallet, relayer, qptProgram, minUnitPrice = 0n }) {
  const read = await readDappTransaction(connection, txBytes);
  const cb = splitComputeBudget(read.instructions);
  checkWrappable(cb.instructions, smartWallet, qptProgram);
  const dappUnits = cb.unitLimit ?? Math.min(MAX_UNITS, DEFAULT_UNITS_PER_IX * cb.instructions.length);
  const unitPrice = cb.unitPrice > minUnitPrice ? cb.unitPrice : minUnitPrice; // the relayer's floor, so it lands
  return {
    dappInstructions: cb.instructions,
    instructions: [...cb.instructions, repayInstruction(smartWallet, relayer, unitPrice)],
    unitPrice,
    heapBytes: cb.heapBytes,
    dappUnits,
    sourceVersion: read.version,
  };
}

// ---- relayer side ----

const isSystemTransfer = (ix) => ix.programId.equals(SystemProgram.programId) && ix.data.length === 12 && Buffer.from(ix.data).readUInt32LE(0) === 2;

/**
 * The relayer's guard. Its key signs the outer transaction, so inside execute_pq it counts as a signer:
 * any inner instruction that names it could spend its SOL. So the relayer may appear in exactly one
 * place, as the recipient of the last instruction, a System transfer from the smart wallet that
 * repays at least the fee.
 */
export function checkRelayRequest(instructions, { smartWallet, relayer, unitPrice }) {
  if (instructions.length < 2) throw new WrapError("NO_REPAYMENT", "expected the dApp's instructions plus a repayment");
  const last = instructions[instructions.length - 1];
  instructions.forEach((ix, i) => {
    if (ix.programId.equals(relayer)) throw new WrapError("RELAYER_REFERENCED", "an instruction names the relayer as its program");
    ix.keys.forEach((k, j) => {
      if (!k.pubkey.equals(relayer)) return;
      const allowed = i === instructions.length - 1 && j === 1 && !k.isSigner;
      if (!allowed) throw new WrapError("RELAYER_REFERENCED", `instruction ${i} uses the relayer's account`);
    });
  });
  if (!isSystemTransfer(last) || !last.keys[0].pubkey.equals(smartWallet) || !last.keys[1].pubkey.equals(relayer)) {
    throw new WrapError("NO_REPAYMENT", "the last instruction must be a transfer from the smart wallet to the relayer");
  }
  const paid = Buffer.from(last.data).readBigUInt64LE(4);
  const due = repayLamports(unitPrice);
  if (paid < due) throw new WrapError("REPAYMENT_TOO_LOW", `repayment ${paid} lamports, at least ${due} due`);
}

/** The outer transaction: compute budget, then execute_pq. Legacy format, the relayer pays. */
export function outerTransaction({ executeIx, unitLimit, unitPrice, heapBytes, payer, blockhash, lastValidBlockHeight }) {
  const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight });
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: unitLimit }));
  if (BigInt(unitPrice) > 0n) tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: BigInt(unitPrice) }));
  if (heapBytes) tx.add(ComputeBudgetProgram.requestHeapFrame({ bytes: heapBytes }));
  tx.add(executeIx);
  return tx;
}

export const pubkey = (s) => new PublicKey(s);

/**
 * Bytes the wrapped transaction will take, as the relayer builds it: legacy, and v0 with the relayer's lookup
 * table holding every account (the best case). Uses a dummy 666-byte signature; `q` is a qpt-core client.
 */
export function estimateWrapped({ q, entry, wallet, relayer, instructions, unitPrice = 0n }) {
  const all = [...instructions, repayInstruction(wallet, relayer, unitPrice)];
  const execute = q.executePq(entry, new Uint8Array(666), 0n, all);
  const outer = [ComputeBudgetProgram.setComputeUnitLimit({ units: MAX_UNITS }), ...(BigInt(unitPrice) > 0n ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: BigInt(unitPrice) })] : []), execute];
  const message = new TransactionMessage({ payerKey: relayer, recentBlockhash: PublicKey.default.toBase58(), instructions: outer });
  const size = (m) => { try { return 1 + 64 + m.serialize().length; } catch { return Infinity; } };
  const addresses = [...new Map(execute.keys.filter((k) => !k.pubkey.equals(relayer)).map((k) => [k.pubkey.toBase58(), k.pubkey])).values()];
  const ideal = new AddressLookupTableAccount({ key: PublicKey.default, state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses } });
  const legacy = size(message.compileToLegacyMessage());
  const best = Math.min(legacy, size(message.compileToV0Message([ideal])));
  return { legacy, best, fits: best <= MAX_LEGACY_BYTES };
}
