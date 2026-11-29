// Prepares qwallet's mainnet mode. Sends NOTHING to mainnet.
//   1. fresh keys, created here (never bb84project keys):
//        keys/mainnet-relayer.json     the relayer's fee payer (fees are repaid; lookup-table rent is the relayer's)
//        keys/mainnet-test-owner.json  owner key for test/mainnet-smoke.mjs
//   2. a mainnet seed pool from a QRNG run, its bits kept in keys/. Needs bb84's QRNG tool: QRNG_SCRIPT=path/to/qrng_braket.py
//      (QRNG_PYTHON: its Python; QRNG_ARGS: extra arguments, for example a real QPU run with --backend braket ... --confirm-qpu).
//      Without arguments it runs Braket's local simulator, and the receipt says LocalSimulator.
//   3. export/mainnet-receipt.json: the run's hashes only (no bits), for recording on mainnet with qproof's
//      relayer key, which lives in bb84project: `node record-receipt.mjs mainnet-receipt.json` there.
// Writes keys/mainnet-state.json and prints what to fund. Safe to rerun.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { Connection, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { client } from "../lib/qpt-core.js";
import { NETWORKS, programConfig } from "../lib/networks.js";

const root = new URL("..", import.meta.url).pathname;
const net = NETWORKS.mainnet;
const q = client(programConfig(net));
const conn = new Connection(process.env.RPC_URL ?? net.upstreamRpc ?? net.rpc, "confirmed");

function keypair(path) {
  if (!existsSync(path)) writeFileSync(path, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600, flag: "wx" });
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}
const relayer = keypair(`${root}keys/mainnet-relayer.json`);
const testOwner = keypair(`${root}keys/mainnet-test-owner.json`);

const poolPath = `${root}keys/seed-pool-mainnet.json`;
if (!existsSync(poolPath)) {
  const qrngScript = process.env.QRNG_SCRIPT ?? (existsSync(`${root}../bb84-falcon/qpu/qrng_braket.py`) ? `${root}../bb84-falcon/qpu/qrng_braket.py` : null);
  if (!qrngScript) throw new Error("set QRNG_SCRIPT to bb84's qrng_braket.py: a mainnet pool must come from a QRNG run whose receipt names its real source");
  const python = process.env.QRNG_PYTHON ?? (existsSync("/opt/braket-venv/bin/python") ? "/opt/braket-venv/bin/python" : "python3");
  const extra = process.env.QRNG_ARGS ? process.env.QRNG_ARGS.split(" ").filter(Boolean) : ["--qubits", "16", "--shots", "4000"];
  execFileSync(python, [qrngScript, "--challenge", randomBytes(32).toString("hex"), ...extra, "--out", poolPath], { stdio: "inherit" });
}
chmodSync(poolPath, 0o600); // seed material
const run = JSON.parse(readFileSync(poolPath, "utf8"));
if (run.source !== "LocalSimulator") throw new Error(`expected a LocalSimulator run, got ${run.source}`);
const receipt = q.receipt(run.job_id);

mkdirSync(`${root}export`, { recursive: true });
const exported = {
  format: "bb84-qproof-record-v1",
  note: "Hashes of a QRNG run for qproof record_job. The bits are not included and stay on the qwallet server.",
  cluster: "mainnet-beta", qproof: q.QPROOF.toBase58(), receipt: receipt.toBase58(),
  job_id: run.job_id, source: run.source, backend: run.backend, circuit_hash: run.circuit_hash, result_hash: run.result_hash, shots: run.shots,
  qubits: run.qubits, created_at: run.created_at,
};
writeFileSync(`${root}export/mainnet-receipt.json`, JSON.stringify(exported, null, 2));

const state = { network: "mainnet", relayer: relayer.publicKey.toBase58(), receipt: receipt.toBase58(),
  pool: "keys/seed-pool-mainnet.json", poolBits: run.bits.length, source: run.source, backend: run.backend };
writeFileSync(`${root}keys/mainnet-state.json`, JSON.stringify(state, null, 2));

const sol = async (k) => (await conn.getBalance(k)) / LAMPORTS_PER_SOL;
const recorded = !!(await conn.getAccountInfo(receipt));
console.log(`
qwallet mainnet mode
  relayer fee payer   ${relayer.publicKey.toBase58()}   ${await sol(relayer.publicKey)} SOL   (suggest 0.05 SOL)
  test owner key      ${testOwner.publicKey.toBase58()}   ${await sol(testOwner.publicKey)} SOL   (suggest 0.03 SOL)
  seed pool           ${run.bits.length} bits, ${run.source} (${run.backend}), job ${run.job_id}
  receipt             ${receipt.toBase58()}   ${recorded ? "recorded on mainnet" : "NOT recorded yet: run record-receipt.mjs in bb84project with export/mainnet-receipt.json"}
`);
