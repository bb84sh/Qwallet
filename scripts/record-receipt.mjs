// Run this in bb84project (where qproof's mainnet relayer key lives), not on the qwallet server.
// Records a qproof receipt from a bb84-qproof-record-v1 file (hashes only, no bits).
//
//   BB84_KEYPAIR=keys/<qproof relayer>.json SOLANA_RPC_URL=<mainnet rpc> node record-receipt.mjs mainnet-receipt.json
//   add --send to actually send; without it, it only checks and prints what it would do.
//
// Needs @solana/web3.js (bb84project has it). The keypair must be qproof's configured relayer.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";

const [path, flag] = process.argv.slice(2);
if (!path) throw new Error("usage: node record-receipt.mjs <mainnet-receipt.json> [--send]");
const rec = JSON.parse(readFileSync(path, "utf8"));
if (rec.format !== "bb84-qproof-record-v1") throw new Error("not a bb84-qproof-record-v1 file");
const SOURCES = ["LocalSimulator", "CloudEmulator", "Qpu"];
if (!SOURCES.includes(rec.source)) throw new Error(`unknown source ${rec.source}`);

const QPROOF = new PublicKey(rec.qproof);
const sha256 = (s) => createHash("sha256").update(s).digest();
const jobId = sha256(rec.job_id);
const receipt = PublicKey.findProgramAddressSync([Buffer.from("receipt"), jobId], QPROOF)[0];
if (receipt.toBase58() !== rec.receipt) throw new Error(`receipt address mismatch: ${receipt.toBase58()} vs ${rec.receipt}`);
const config = PublicKey.findProgramAddressSync([Buffer.from("config")], QPROOF)[0];

const conn = new Connection(process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", "confirmed");
const wallet = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.BB84_KEYPAIR, "utf8"))));
const cfg = await conn.getAccountInfo(config);
const configuredRelayer = new PublicKey(cfg.data.subarray(40, 72));
if (!configuredRelayer.equals(wallet.publicKey)) throw new Error(`${wallet.publicKey.toBase58()} is not qproof's relayer (${configuredRelayer.toBase58()})`);
if (await conn.getAccountInfo(receipt)) { console.log(`receipt already recorded: ${receipt.toBase58()}`); process.exit(0); }

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const backend = Buffer.from(rec.backend, "utf8");
const discriminator = sha256("global:record_job").subarray(0, 8);
const data = Buffer.concat([discriminator, jobId, Buffer.from([SOURCES.indexOf(rec.source)]), u32(backend.length), backend,
  Buffer.from(rec.circuit_hash, "hex"), Buffer.from(rec.result_hash, "hex"), u32(rec.shots)]);
const ix = new TransactionInstruction({ programId: QPROOF, data, keys: [
  { pubkey: wallet.publicKey, isSigner: true, isWritable: true }, { pubkey: config, isSigner: false, isWritable: true },
  { pubkey: receipt, isSigner: false, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }] });

console.log(`qproof record_job: ${rec.source} ${rec.backend}, job ${rec.job_id}, ${rec.shots} shots -> receipt ${receipt.toBase58()}`);
if (flag !== "--send") { console.log("dry run: add --send to record it"); process.exit(0); }
const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [wallet], { commitment: "confirmed" });
console.log(`recorded: https://explorer.solana.com/tx/${sig}`);
