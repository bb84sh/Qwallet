// Does a real dApp's transaction work through QWallet? Asks dApp APIs (Jupiter, Raydium) to build swaps for the
// mainnet test quantum wallet exactly as their websites would, then runs QWallet's wrapping on them and measures
// the wrapped transaction against Solana's 1,232-byte limit. Read-only: nothing is signed or sent.
//   node test/dapp-compat.mjs            (writes logs/dapp-compat.log)
import { AddressLookupTableAccount, ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { NETWORKS, programConfig } from "../lib/networks.js";
import { client } from "../lib/qpt-core.js";
import { MAX_LEGACY_BYTES, WrapError, checkWrappable, readDappTransaction, repayInstruction, splitComputeBudget } from "../lib/wrap.js";

const net = NETWORKS.mainnet;
const conn = new Connection(process.env.RPC_URL ?? net.upstreamRpc, "confirmed");
const q = client(programConfig(net));
const OWNER = new PublicKey("F9ivJtjrb9EekscG6kJKKa9U4nFsp2GQW94espGPsgpk"); // mainnet test owner (entry #119)
const entry = q.entry(OWNER);
const wallet = q.wallet(entry); // HiFGFuXd…, the quantum wallet dApps see
const RELAYER = new PublicKey("BCmY9QiH9kvqjyk6hmkqCFN43HiTVm78Jp4NcuTz5R5L");
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const getJson = async (url, init) => { const r = await fetch(url, init); const t = await r.text(); if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 200)}`); return JSON.parse(t); };

const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
async function jupiter({ maxAccounts, direct, legacy, input = SOL, output = USDC, amount = "1000000", wrap = true }) {
  const qs = new URLSearchParams({ inputMint: input, outputMint: output, amount, slippageBps: "100" });
  if (maxAccounts) qs.set("maxAccounts", String(maxAccounts));
  if (direct) qs.set("onlyDirectRoutes", "true");
  if (legacy) qs.set("asLegacyTransaction", "true");
  const quote = await getJson(`https://lite-api.jup.ag/swap/v1/quote?${qs}`);
  const swap = await getJson("https://lite-api.jup.ag/swap/v1/swap", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ quoteResponse: quote, userPublicKey: wallet.toBase58(), wrapAndUnwrapSol: wrap, dynamicComputeUnitLimit: true, asLegacyTransaction: !!legacy }) });
  return { bytes: Buffer.from(swap.swapTransaction, "base64"), route: quote.routePlan.map((r) => r.swapInfo.label).join(" → ") };
}
async function raydium() {
  const base = "https://transaction-v1.raydium.io";
  const quote = await getJson(`${base}/compute/swap-base-in?inputMint=${SOL}&outputMint=${USDC}&amount=1000000&slippageBps=100&txVersion=V0`);
  const tx = await getJson(`${base}/transaction/swap-base-in`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ computeUnitPriceMicroLamports: "10000", swapResponse: quote, txVersion: "V0", wallet: wallet.toBase58(), wrapSol: true, unwrapSol: false }) });
  const list = tx.data ?? [];
  return { bytes: Buffer.from(list[list.length - 1].transaction, "base64"), route: `Raydium (${list.length} transaction${list.length === 1 ? "" : "s"})`, count: list.length };
}

/** Size of the wrapped transaction, the way the relayer builds it, with a dummy 666-byte Falcon signature. */
function wrappedSize(instructions, unitPrice, tables) {
  const all = [...instructions, repayInstruction(wallet, RELAYER, unitPrice)];
  const execute = q.executePq(entry, new Uint8Array(666), 0n, all);
  const outer = [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: unitPrice }), execute];
  const message = new TransactionMessage({ payerKey: RELAYER, recentBlockhash: PublicKey.default.toBase58(), instructions: outer });
  const size = (m) => { try { return 1 + 64 + m.serialize().length; } catch { return Infinity; } };
  return { message: execute, legacy: size(message.compileToLegacyMessage()), v0: size(message.compileToV0Message(tables)) };
}

const lines = [];
const log = (s = "") => { console.log(s); lines.push(s); };
log(`QWallet dApp compatibility on Solana mainnet, ${new Date().toISOString()}`);
log(`quantum wallet ${wallet.toBase58()} (entry #119). Limit ${MAX_LEGACY_BYTES} bytes per transaction.`);
const cases = [
  ["Jupiter swap, best route (as jup.ag)", () => jupiter({})],
  ["Jupiter swap, maxAccounts=32", () => jupiter({ maxAccounts: 32 })],
  ["Jupiter swap, maxAccounts=16", () => jupiter({ maxAccounts: 16 })],
  ["Jupiter swap, direct route, maxAccounts=12", () => jupiter({ direct: true, maxAccounts: 12 })],
  ["Jupiter swap, legacy transaction", () => jupiter({ legacy: true })],
  ["Jupiter swap SOL→USDC, wrapAndUnwrapSol off (wallet already holds wSOL)", () => jupiter({ wrap: false })],
  ["Jupiter swap USDC→USDT (token to token)", () => jupiter({ input: USDC, output: USDT, amount: "1000000" })],
  ["Jupiter swap USDC→JUP (token to token)", () => jupiter({ input: USDC, output: JUP, amount: "1000000" })],
  ["Jupiter swap USDC→SOL (unwraps SOL at the end)", () => jupiter({ input: USDC, output: SOL, amount: "1000000" })],
  ["Raydium swap (trade API)", () => raydium()],
];
const only = process.env.CASES ? new RegExp(process.env.CASES) : null;
for (const [name, get] of cases) {
  if (only && !only.test(name)) continue;
  await new Promise((r) => setTimeout(r, 4000)); // Jupiter's free API rate-limits bursts
  log(`\n== ${name}`);
  let got;
  try { got = await get(); } catch (e) { log(`  API error: ${e.message}`); continue; }
  try {
    const read = await readDappTransaction(conn, got.bytes);
    const cb = splitComputeBudget(read.instructions);
    const accounts = new Set(cb.instructions.flatMap((i) => [i.programId.toBase58(), ...i.keys.map((k) => k.pubkey.toBase58())]));
    log(`  route: ${got.route}`);
    log(`  dApp transaction: ${got.bytes.length} bytes, ${read.version === "legacy" ? "legacy" : `v0 with ${read.lookupTables.length} lookup table(s)`}, ${cb.instructions.length} instructions, ${accounts.size} accounts`);
    let wrappable = "yes";
    try { checkWrappable(cb.instructions, wallet, q.QPT); } catch (e) { wrappable = `NO: ${e instanceof WrapError ? e.code : ""} ${e.message}`; }
    log(`  wrappable (only the quantum wallet signs, no call into qpt): ${wrappable}`);
    const dappTables = await Promise.all(read.lookupTables.map(async (k) => (await conn.getAddressLookupTable(k)).value));
    const everything = [...accounts, entry.toBase58(), wallet.toBase58()].filter((a) => a !== q.QPT.toBase58()).map((a) => new PublicKey(a));
    const ideal = new AddressLookupTableAccount({ key: Keypair.generate().publicKey, state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: everything } });
    const unitPrice = cb.unitPrice > 10_000n ? cb.unitPrice : 10_000n;
    const withDapp = wrappedSize(cb.instructions, unitPrice, dappTables);
    const withIdeal = wrappedSize(cb.instructions, unitPrice, [ideal]);
    const fmt = (n) => (Number.isFinite(n) ? `${n} B ${n <= MAX_LEGACY_BYTES ? "fits" : "TOO BIG"}` : "too big to encode");
    log(`  wrapped: legacy ${fmt(withDapp.legacy)} · v0 with the dApp's tables ${fmt(withDapp.v0)} · v0 with an ideal table ${fmt(withIdeal.v0)}`);
    log(`  on QSOLANA (4,096-byte transactions, no tables): ${Number.isFinite(withDapp.legacy) && withDapp.legacy <= 4096 ? `fits (${withDapp.legacy} B)` : "too big"}`);
  } catch (e) {
    log(`  analysis error: ${e.message}`);
  }
}
const { writeFileSync } = await import("node:fs");
writeFileSync(new URL("../logs/dapp-compat.log", import.meta.url), lines.join("\n") + "\n");
