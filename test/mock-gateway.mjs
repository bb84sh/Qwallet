// A stand-in for the bb84 Quantum Gateway on the private test validator, for qwallet's tests. NOT a QPU:
// counts are random bits from this process. It speaks the same API as gateway.bb84.fun (quotes, x402 v2
// "exact" 402 challenge, jobs) and really settles the payment on localnet as the facilitator (fee payer),
// then records a qproof receipt with source Qpu, signed by localnet's qproof relayer (keys/relayer.json).
// The Qpu label is only true of the real gateway; this mock exists to test the wallet's side end to end.
import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { client, hash, u32 } from "../lib/qpt-core.js";
import { NETWORKS, programConfig } from "../lib/networks.js";
import { TOKEN, ata, createAtaIdempotent } from "../lib/tokens.js";
import { QRNG_SHOTS, countsHash } from "../lib/qpu.js";

const root = new URL("..", import.meta.url).pathname;
const BACKEND = "mock:test-qpu";

export async function startMockGateway({ port = 8492 } = {}) {
  const net = NETWORKS.localnet;
  const conn = new Connection(net.rpc, "confirmed");
  const q = client(programConfig(net));
  const qproofRelayer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${root}keys/relayer.json`, "utf8"))));
  const facilitator = Keypair.generate();
  const treasury = Keypair.generate();
  const mint = Keypair.generate();
  await conn.confirmTransaction(await conn.requestAirdrop(facilitator.publicKey, 2 * LAMPORTS_PER_SOL), "confirmed");
  await sendAndConfirmTransaction(conn, new Transaction().add(
    SystemProgram.createAccount({ fromPubkey: facilitator.publicKey, newAccountPubkey: mint.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(82), space: 82, programId: TOKEN }),
    new TransactionInstruction({ programId: TOKEN, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }], data: Buffer.concat([Buffer.from([20, 6]), facilitator.publicKey.toBuffer(), Buffer.from([0])]) }),
    createAtaIdempotent(facilitator.publicKey, treasury.publicKey, mint.publicKey),
  ), [facilitator, mint], { commitment: "confirmed" });

  const PRICE_TASK = 900_000n, PRICE_SHOT = 1_275n;
  const price = PRICE_TASK + PRICE_SHOT * BigInt(QRNG_SHOTS);
  const payment = { asset: mint.publicKey.toBase58(), decimals: 6, symbol: "tUSDC", pay_to: treasury.publicKey.toBase58(), network: "solana:localnet", scheme: "exact", x402_version: 2 };
  const quotes = new Map();
  const jobs = new Map();
  const base = `http://127.0.0.1:${port}`;

  async function recordReceipt(jobId, counts) {
    const QPROOF = q.QPROOF;
    const config = PublicKey.findProgramAddressSync([Buffer.from("config")], QPROOF)[0];
    const receipt = q.receipt(jobId);
    const str = (s) => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s)]);
    const disc = Buffer.from(programConfig(net).qproof.instructions.record_job);
    const data = Buffer.concat([disc, hash(jobId), Buffer.from([2]) /* Qpu */, str(BACKEND), Buffer.alloc(32, 7), Buffer.from(countsHash(counts), "hex"), u32(QRNG_SHOTS)]);
    await sendAndConfirmTransaction(conn, new Transaction().add(new TransactionInstruction({ programId: QPROOF, data, keys: [
      { pubkey: qproofRelayer.publicKey, isSigner: true, isWritable: true }, { pubkey: config, isSigner: false, isWritable: true },
      { pubkey: receipt, isSigner: false, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }] })),
    [qproofRelayer], { commitment: "confirmed" });
    return receipt.toBase58();
  }

  async function settle(header, quote) {
    const p = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    const tx = VersionedTransaction.deserialize(Buffer.from(p.payload.transaction, "base64"));
    const keys = tx.message.staticAccountKeys;
    if (!keys[0].equals(facilitator.publicKey)) throw new Error("fee payer isn't the facilitator");
    const ix = tx.message.compiledInstructions.find((i) => keys[i.programIdIndex].equals(TOKEN));
    const d = Buffer.from(ix.data);
    if (d[0] !== 12 || d.readBigUInt64LE(1) !== BigInt(quote.price.amount)) throw new Error("wrong transfer amount");
    if (!keys[ix.accountKeyIndexes[2]].equals(ata(treasury.publicKey, mint.publicKey))) throw new Error("wrong recipient");
    tx.sign([facilitator]);
    const sig = await conn.sendRawTransaction(tx.serialize());
    const c = await conn.confirmTransaction(sig, "confirmed");
    if (c.value.err) throw new Error(`payment failed: ${JSON.stringify(c.value.err)}`);
    return sig;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const send = (status, body, headers = {}) => { res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*", ...headers }); res.end(JSON.stringify(body)); };
    let body = "";
    for await (const c of req) body += c;
    try {
      if (req.method === "GET" && url.pathname === "/v1/info") return send(200, { service: "mock gateway (tests only, NOT a QPU)", network: "solana-localnet", payment });
      if (req.method === "GET" && url.pathname === "/v1/backends") {
        return send(200, [{ id: BACKEND, data: "qpu", gated: true, paused: false, max_qubits: 16, max_shots: 4096, provider: "mock",
          price_per_task: Number(PRICE_TASK), price_per_shot: Number(PRICE_SHOT),
          live: { vendor: "Mock", name: "Test QPU (simulated)", online: true, qubits: 16, queue: "0", status: "ONLINE" } }]);
      }
      if (req.method === "POST" && url.pathname === "/v1/quotes") {
        const r = JSON.parse(body || "{}");
        if (r.backend !== BACKEND || r.circuit !== "qrng:16") return send(400, { error: "unknown backend or circuit" });
        const id = `q_${randomUUID().replace(/-/g, "")}`;
        const quote = { id, backend: BACKEND, data: "qpu", shots: r.shots, status: "open", pay_url: `${base}/v1/quotes/${id}/run`, pay_method: "POST",
          price: { amount: (PRICE_TASK + PRICE_SHOT * BigInt(r.shots)).toString(), ...payment, display: `${Number(price) / 1e6} tUSDC` } };
        quotes.set(id, quote);
        return send(200, quote);
      }
      const runMatch = url.pathname.match(/^\/v1\/quotes\/([^/]+)\/run$/);
      if (req.method === "POST" && runMatch) {
        const quote = quotes.get(runMatch[1]);
        if (!quote || quote.status !== "open") return send(409, { error: "quote not open" });
        const header = req.headers["payment-signature"];
        if (!header) {
          const challenge = { x402Version: 2, error: "Payment-Signature header is required", resource: { url: quote.pay_url },
            accepts: [{ scheme: "exact", network: payment.network, amount: quote.price.amount, payTo: payment.pay_to, maxTimeoutSeconds: 300, asset: payment.asset, extra: { feePayer: facilitator.publicKey.toBase58() } }] };
          return send(402, challenge, { "payment-required": Buffer.from(JSON.stringify(challenge)).toString("base64") });
        }
        const paymentTx = await settle(header, quote);
        quote.status = "used";
        const id = `j_${randomUUID().replace(/-/g, "")}`;
        const job = { id, status: "running", backend: BACKEND, data: "qpu", shots: quote.shots, payment: { tx: paymentTx } };
        jobs.set(id, job);
        setTimeout(async () => {
          const counts = {};
          for (let i = 0; i < quote.shots; i++) { const b = [...randomBytes(2)].map((x) => x.toString(2).padStart(8, "0")).join(""); counts[b] = (counts[b] ?? 0) + 1; }
          const h = countsHash(counts);
          const receipt = await recordReceipt(id, counts);
          Object.assign(job, { status: "completed", result: {
            counts: { format: "bb84-qsim-counts-v1", backend: BACKEND, source: "Qpu", job_id: id, shots: quote.shots, counts, result_hash: h },
            receipt: { format: "bb84-qgateway-receipt-v0", job_id: id, data: "qpu", source: "Qpu", backend: BACKEND, result_hash: h, shots: quote.shots, payment_tx: paymentTx,
              onchain: { network: "localnet", receipt } } } });
        }, 2500);
        return send(202, job);
      }
      const jobMatch = url.pathname.match(/^\/v1\/jobs\/([^/]+)$/);
      if (req.method === "GET" && jobMatch) return jobs.has(jobMatch[1]) ? send(200, jobs.get(jobMatch[1])) : send(404, { error: "no such job" });
      return send(404, { error: "not found" });
    } catch (e) {
      return send(402, { error: e.message });
    }
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));

  /** Test helper: gives `owner` some test USDC. */
  async function fund(owner, amount) {
    const o = new PublicKey(owner);
    const mintTo = new TransactionInstruction({ programId: TOKEN, data: Buffer.concat([Buffer.from([7]), Buffer.from(new BigUint64Array([BigInt(amount)]).buffer)]), keys: [
      { pubkey: mint.publicKey, isSigner: false, isWritable: true }, { pubkey: ata(o, mint.publicKey), isSigner: false, isWritable: true },
      { pubkey: facilitator.publicKey, isSigner: true, isWritable: false }] });
    await sendAndConfirmTransaction(conn, new Transaction().add(createAtaIdempotent(facilitator.publicKey, o, mint.publicKey), mintTo), [facilitator], { commitment: "confirmed" });
  }
  return { server, fund, price, mint: mint.publicKey, treasury: treasury.publicKey, close: () => server.close(), jobs };
}
