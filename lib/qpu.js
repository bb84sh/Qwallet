// Real-QPU key seeding through the bb84 Quantum Gateway (quantum-gateway/, hosted at gateway.bb84.fun).
//
//   1. quote a QRNG circuit (qrng:16, each qubit H then measure) on a QPU backend      free
//   2. POST the quote's pay_url -> 402 with x402 v2 "exact" requirements              free
//   3. the owner key signs a USDC transferChecked to payTo; the gateway's facilitator
//      pays the network fee and settles; the job runs on the QPU                       USDC
//   4. the job returns the measured counts and the qproof receipt the gateway records on-chain
//   5. seed = sha256(KEYGEN_DOMAIN || "qpu" || job id || counts || 32 local random bytes)
// The payment transaction is built like quantum-gateway/ui/src/x402.js (x402-rs's client):
// [SetComputeUnitLimit, SetComputeUnitPrice, TransferChecked, Memo(random nonce)], fee payer = facilitator.
import { ComputeBudgetProgram, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { sha256 } from "@noble/hashes/sha256";
import { Buffer } from "buffer";
import { KEYGEN_DOMAIN, hash } from "./qpt-core.js";
import { TOKEN, ata, transferChecked } from "./tokens.js";

export const QRNG_CIRCUIT = "qrng:16";
export const QRNG_SHOTS = 128; // 2,048 measured bits; the seed also mixes in 32 local random bytes
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const QPROOF_SOURCES = ["LocalSimulator", "CloudEmulator", "Qpu"];

export function gatewayClient(base, fetchImpl = fetch) {
  const json = async (path, init) => {
    const res = await fetchImpl(`${base}${path}`, init);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body.error ?? body.message ?? `gateway ${res.status}`), { status: res.status });
    return body;
  };
  return {
    info: () => json("/v1/info"),
    backends: async () => {
      const b = await json("/v1/backends");
      return Array.isArray(b) ? b : b.backends ?? [];
    },
    quote: (backend) => json("/v1/quotes", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ circuit: QRNG_CIRCUIT, backend, shots: QRNG_SHOTS }) }),
    /** The x402 requirements for a pay_url (a 402 without payment; nothing is charged). */
    async challenge(payUrl) {
      const res = await fetchImpl(payUrl, { method: "POST" });
      if (res.status !== 402) {
        const body = await res.json().catch(() => ({}));
        throw Object.assign(new Error(body.error ?? `expected 402 from the gateway, got ${res.status}`), { status: res.status });
      }
      const header = res.headers.get("payment-required");
      if (!header) throw new Error("402 without a Payment-Required header");
      return JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    },
    /** Pays and runs: 200 with the job, or 202 while it runs (poll job()). */
    async pay(payUrl, paymentHeader) {
      const res = await fetchImpl(payUrl, { method: "POST", headers: { "payment-signature": paymentHeader } });
      const body = await res.json().catch(() => ({}));
      if (res.status !== 200 && res.status !== 202) throw Object.assign(new Error(body.error ?? `payment refused (${res.status})`), { status: res.status });
      return body;
    },
    job: (id) => json(`/v1/jobs/${id}`),
  };
}

/** Price of the QRNG run on a backend, in the asset's smallest unit. */
export const runPrice = (backend) => BigInt(backend.price_per_task) + BigInt(backend.price_per_shot) * BigInt(QRNG_SHOTS);

/** Checks the 402 requirement is exactly the quoted price, asset, recipient and network. */
export function checkRequirement(challenge, quote) {
  const r = challenge?.accepts?.find((a) => a.scheme === "exact");
  if (!r) throw new Error("the gateway offers no x402 'exact' payment");
  const p = quote.price;
  if (r.amount !== p.amount || r.asset !== p.asset || r.payTo !== p.pay_to || r.network !== p.network) {
    throw new Error("the payment requested doesn't match the quote; not paying");
  }
  if (!r.extra?.feePayer) throw new Error("no facilitator fee payer in the payment requirements");
  return r;
}

/** The Payment-Signature header: a transaction the owner signs, the facilitator pays for and submits. */
export function buildPayment({ requirement, resource, owner, blockhash, decimals, tokenProgram = TOKEN, unitPrice = 1 }) {
  const mint = new PublicKey(requirement.asset);
  const payTo = new PublicKey(requirement.payTo);
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const message = new TransactionMessage({
    payerKey: new PublicKey(requirement.extra.feePayer),
    recentBlockhash: blockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: unitPrice }),
      transferChecked(ata(owner.publicKey, mint, tokenProgram), mint, ata(payTo, mint, tokenProgram), owner.publicKey, BigInt(requirement.amount), decimals, tokenProgram),
      new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from(nonce) }),
    ],
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign([owner]); // only the owner's slot; the facilitator adds the fee payer's signature
  const payload = { x402Version: 2, accepted: requirement, payload: { transaction: Buffer.from(tx.serialize()).toString("base64") }, ...(resource ? { resource } : {}) };
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

/** sha256 of "bits:count" lines in sorted order, as quantum-gateway's qg-core result_hash. */
export function countsHash(counts) {
  const lines = Object.keys(counts).sort().map((b) => `${b}:${counts[b]}`);
  return Buffer.from(sha256(Buffer.from(lines.join("\n")))).toString("hex");
}

/**
 * Checks a finished job and its on-chain receipt, then derives the 32-byte seed.
 * `receiptAccount` is the qproof receipt's account data (fetched by the caller) and `qproof` its program id.
 */
export function seedFromJob(job, { backend, receiptAccount, qproof, own32 }) {
  const r = job?.result;
  if (job?.status !== "completed" || !r) throw new Error(`the job isn't completed (${job?.status})`);
  if (job.backend !== backend || r.receipt.backend !== backend) throw new Error("the job ran on another backend than chosen");
  if (job.data !== "qpu" || r.receipt.data !== "qpu" || r.receipt.source !== "Qpu") throw new Error("the job isn't labelled as real QPU data");
  const counts = r.counts.counts;
  const h = countsHash(counts);
  if (h !== r.counts.result_hash || h !== r.receipt.result_hash) throw new Error("the counts don't match their hash");
  const shots = Object.values(counts).reduce((a, c) => a + Number(c), 0);
  if (shots !== QRNG_SHOTS) throw new Error(`expected ${QRNG_SHOTS} shots, got ${shots}`);
  const onchain = r.receipt.onchain?.receipt;
  if (!onchain) throw new Error(`the gateway didn't record a qproof receipt${r.receipt.onchain?.error ? `: ${r.receipt.onchain.error}` : ""}`);

  // The receipt account: 8 discriminator | job_id 32 | source 1 | backend (u32 len + bytes) | circuit_hash 32 | result_hash 32 | shots u32 …
  if (!receiptAccount || !receiptAccount.owner.equals(qproof)) throw new Error("the qproof receipt isn't on-chain");
  const d = Buffer.from(receiptAccount.data);
  const source = QPROOF_SOURCES[d[40]];
  const backendLen = d.readUInt32LE(41);
  const resultHash = d.subarray(41 + 4 + backendLen + 32, 41 + 4 + backendLen + 64).toString("hex");
  if (source !== "Qpu") throw new Error(`the on-chain receipt says ${source}, not Qpu`);
  if (resultHash !== h) throw new Error("the on-chain receipt is for other results");

  const lines = Object.keys(counts).sort().map((b) => `${b}:${counts[b]}`).join("\n");
  return { seed: hash(KEYGEN_DOMAIN, "qpu", job.id, lines, own32), receipt: onchain, jobId: job.id, shots, outcomes: Object.keys(counts).length };
}
