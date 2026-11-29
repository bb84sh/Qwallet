// One-time setup of the private test validator (scripts/localnet.sh) for qwallet:
//   1. relayer key (keys/relayer.json, created once) and SOL for it and the deploy authority
//   2. qpt's key table (initialize)
//   3. qproof's config, with the relayer as the account allowed to record receipts
//   4. a seed pool, recorded in qproof as LocalSimulator. The relayer hands out 1,024-bit chunks of it;
//      wallets mix in their own randomness. Made with bb84's QRNG tool on Braket's local simulator when
//      QRNG_SCRIPT points to qrng_braket.py (QRNG_PYTHON: its Python), otherwise from the OS's random
//      generator (backend "local:os-random"). Test validator only: never a QPU, and labelled as such.
// Writes keys/localnet-state.json. Safe to rerun: each step is skipped when already done.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, TransactionInstruction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { client, hash, u32 } from "../lib/qpt-core.js";
import { NETWORKS, programConfig } from "../lib/networks.js";

const root = new URL("..", import.meta.url).pathname;
const net = NETWORKS.localnet;
const cfg = programConfig(net);
const q = client(cfg);
const conn = new Connection(net.rpc, "confirmed");

function keypair(path) {
  if (!existsSync(path)) writeFileSync(path, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600, flag: "wx" });
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}
const relayer = keypair(`${root}keys/relayer.json`);
const authority = keypair(`${root}keys/deploy-authority.json`);

async function airdrop(pubkey, sol) {
  if ((await conn.getBalance(pubkey)) >= sol * LAMPORTS_PER_SOL / 2) return;
  const sig = await conn.requestAirdrop(pubkey, sol * LAMPORTS_PER_SOL);
  await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
}
const send = (ixs, signers) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: "confirmed" });
const w = (pubkey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey, isSigner = false) => ({ pubkey, isSigner, isWritable: false });
const anchorIx = (program, name, keys, data = Buffer.alloc(0)) => new TransactionInstruction({
  programId: new PublicKey(program.address), keys, data: Buffer.concat([Buffer.from(program.instructions[name]), data]),
});

await airdrop(relayer.publicKey, 100);
await airdrop(authority.publicKey, 10);
console.log(`relayer ${relayer.publicKey.toBase58()}, deploy authority ${authority.publicKey.toBase58()}`);

// 2. qpt table
if (!(await conn.getAccountInfo(q.table()))) {
  await send([anchorIx(cfg.qpt, "initialize", [w(relayer.publicKey, true), w(q.table()), r(SystemProgram.programId)])], [relayer]);
  console.log("qpt table initialized");
}

// 3. qproof config
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const qproofConfig = PublicKey.findProgramAddressSync([Buffer.from("config")], q.QPROOF)[0];
const programData = PublicKey.findProgramAddressSync([q.QPROOF.toBuffer()], UPGRADEABLE_LOADER)[0];
if (!(await conn.getAccountInfo(qproofConfig))) {
  await send([anchorIx(cfg.qproof, "initialize",
    [w(authority.publicKey, true), w(qproofConfig), r(programData), r(SystemProgram.programId)], relayer.publicKey.toBuffer())], [authority]);
  console.log("qproof initialized");
}

// 4. seed pool from the local simulator, and its receipt
const poolPath = `${root}keys/seed-pool-local.json`;
const qrngScript = process.env.QRNG_SCRIPT ?? (existsSync(`${root}../bb84-falcon/qpu/qrng_braket.py`) ? `${root}../bb84-falcon/qpu/qrng_braket.py` : null);
if (!existsSync(poolPath)) {
  if (qrngScript) {
    const python = process.env.QRNG_PYTHON ?? (existsSync("/opt/braket-venv/bin/python") ? "/opt/braket-venv/bin/python" : "python3");
    execFileSync(python, [qrngScript, "--challenge", randomBytes(32).toString("hex"), "--qubits", "16", "--shots", "4000", "--out", poolPath], { stdio: "inherit" });
  } else {
    // bb84-qrng-v1 layout, from the OS's random generator: 64,000 bits.
    const bits = [...randomBytes(8000)].map((b) => b.toString(2).padStart(8, "0")).join("");
    const sha = (x) => createHash("sha256").update(x).digest("hex");
    const circuit = "os-random: 64000 bits from node:crypto randomBytes (test validator only, not a quantum device)";
    writeFileSync(poolPath, JSON.stringify({ format: "bb84-qrng-v1", source: "LocalSimulator", backend: "local:os-random", job_id: `local-os-random-${Date.now()}`,
      created_at: new Date().toISOString(), circuit, circuit_hash: sha(circuit), qubits: 16, shots: 4000, detections: bits.length, bits, result_hash: sha(bits) }), { mode: 0o600 });
    console.log("seed pool from the OS's random generator (no QRNG_SCRIPT): test validator only");
  }
}
chmodSync(poolPath, 0o600); // seed material
const run = JSON.parse(readFileSync(poolPath, "utf8"));
if (run.source !== "LocalSimulator") throw new Error(`expected a LocalSimulator run, got ${run.source}`);
const receipt = q.receipt(run.job_id);
if (!(await conn.getAccountInfo(receipt))) {
  const str = (s) => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s)]);
  const args = Buffer.concat([hash(run.job_id), Buffer.from([0]) /* LocalSimulator */, str(run.backend),
    Buffer.from(run.circuit_hash, "hex"), Buffer.from(run.result_hash, "hex"), u32(run.shots)]);
  await send([anchorIx(cfg.qproof, "record_job",
    [w(relayer.publicKey, true), w(qproofConfig), w(receipt), r(SystemProgram.programId)], args)], [relayer]);
  console.log("receipt recorded");
}
const state = { network: "localnet", relayer: relayer.publicKey.toBase58(), receipt: receipt.toBase58(),
  pool: "keys/seed-pool-local.json", poolBits: run.bits.length, source: run.source, backend: run.backend };
writeFileSync(`${root}keys/localnet-state.json`, JSON.stringify(state, null, 2));
console.log(state);
