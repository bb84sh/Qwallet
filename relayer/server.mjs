// qwallet relayer: submits Falcon-signed execute_pq requests and pays their fee, which the smart
// wallet repays inside the same transaction. Holds only its own fee-paying key, never a user key.
//
//   GET  /api/info     network, relayer address, receipt for new keys, fee rules
//   POST /api/seed     {}                        -> one never-reused 1,024-bit chunk of the seed pool
//   POST /api/faucet   {address}                 -> test SOL (localnet: airdrop; one grant per address)
//   POST /api/relay    {entry, signature, expiresAtSlot, instructions, unitPrice, heapBytes, mode}
//                      mode "send" -> {signature, units, bytes}; mode "sign" -> {transaction} (base64, not sent);
//                      requireLegacy: never fall back to v0 (signTransaction of a legacy dApp transaction)
//   POST /api/rpc      JSON-RPC read proxy for the extension (public mainnet RPC refuses browser-extension origins):
//                      an allowlist of the wallet's own methods, forwarded to UPSTREAM_RPC, rate-limited per IP
//   GET  /dapp/...     the test dApp (test/dapp), for development
//
// Env: NETWORK (localnet | mainnet), PORT (8787 localnet, 8788 mainnet), HOST (127.0.0.1),
//      KEYS_DIR (keys/: relayer key, <network>-state.json, seed pool, pool/lookup-table bookkeeping),
//      RELAYER_KEYPAIR (KEYS_DIR/relayer.json or KEYS_DIR/<network>-relayer.json), RPC_URL (overrides the network's RPC),
//      TRUST_PROXY=1 behind nginx: the client IP comes from X-Real-IP.
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { AddressLookupTableAccount, AddressLookupTableProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { client, ixFromJson } from "../lib/qpt-core.js";
import { NETWORKS, programConfig } from "../lib/networks.js";
import { MAX_LEGACY_BYTES, MAX_UNITS, WrapError, checkRelayRequest, outerTransaction } from "../lib/wrap.js";
import { loadVerifier, verifyPrepared } from "../lib/falcon-verify.js";

const root = new URL("..", import.meta.url).pathname;
const NETWORK = process.env.NETWORK ?? "localnet";
const PORT = Number(process.env.PORT ?? (NETWORK === "mainnet" ? 8788 : 8787));
const HOST = process.env.HOST ?? "127.0.0.1";
const net = NETWORKS[NETWORK];
if (!net) throw new Error(`unknown NETWORK ${NETWORK}`);
const q = client(programConfig(net));
const UPSTREAM_RPC = process.env.RPC_URL ?? net.upstreamRpc ?? net.rpc;
const conn = new Connection(UPSTREAM_RPC, "confirmed");
const KEYS = (process.env.KEYS_DIR ?? `${root}keys`).replace(/\/$/, "");
const TRUST_PROXY = process.env.TRUST_PROXY === "1";
const defaultKey = NETWORK === "localnet" ? "relayer.json" : `${NETWORK}-relayer.json`;
const relayer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.RELAYER_KEYPAIR ?? `${KEYS}/${defaultKey}`, "utf8"))));
// Off-chain Falcon check (blueshift builds store the 1,024-byte prepared key the verifier takes).
const OFFCHAIN_VERIFY = net.qpt.build === "blueshift";
if (OFFCHAIN_VERIFY) await loadVerifier(async () => readFileSync(`${root}wasm/falcon512-verify.wasm`));
const MIN_UNIT_PRICE = BigInt(net.minUnitPrice ?? 0);
const receiptReady = async () => !!(await conn.getAccountInfo(new PublicKey(state.receipt)));
const state = JSON.parse(readFileSync(`${KEYS}/${NETWORK}-state.json`, "utf8"));
const pool = JSON.parse(readFileSync(join(KEYS, state.pool.replace(/^keys\//, "")), "utf8"));
const usedPath = `${KEYS}/${NETWORK}-pool-used.json`;
const used = new Set(existsSync(usedPath) ? JSON.parse(readFileSync(usedPath, "utf8")) : []);
const CHUNK_BITS = 1024;

// ---- limits ----
const hits = new Map(); // ip -> timestamps
function limited(ip, max, windowMs) {
  const now = Date.now();
  const list = (hits.get(`${ip}:${max}`) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(`${ip}:${max}`, list);
  return list.length > max;
}
const granted = new Set();

// ---- handlers ----
const info = async () => ({
  network: NETWORK, chain: net.chain, rpc: net.rpc, relayer: relayer.publicKey.toBase58(),
  qpt: net.qpt.address, build: net.qpt.build, receipt: state.receipt, receiptSource: state.source,
  baseFeeLamports: 5000, maxUnits: MAX_UNITS, maxLegacyBytes: MAX_LEGACY_BYTES, minUnitPrice: MIN_UNIT_PRICE.toString(),
  receiptReady: await receiptReady(), realFunds: !!net.realFunds,
});

async function seed() {
  if (!(await receiptReady())) throw new WrapError("RECEIPT_PENDING", `the seed pool's qproof receipt ${state.receipt} isn't on-chain yet`);
  const chunks = Math.floor(pool.bits.length / CHUNK_BITS);
  let i = 0;
  while (i < chunks && used.has(i)) i++;
  if (i === chunks) throw new WrapError("POOL_EMPTY", "the seed pool is used up");
  used.add(i);
  writeFileSync(usedPath, JSON.stringify([...used]));
  const bits = pool.bits.slice(i * CHUNK_BITS, (i + 1) * CHUNK_BITS);
  const bytes = Buffer.alloc(CHUNK_BITS / 8);
  for (let b = 0; b < CHUNK_BITS; b++) if (bits[b] === "1") bytes[b >> 3] |= 0x80 >> (b & 7);
  return { chunk: bytes.toString("hex"), index: i, receipt: state.receipt, source: state.source, backend: state.backend };
}

async function faucet({ address }) {
  const to = new PublicKey(address);
  if (granted.has(to.toBase58())) throw new WrapError("FAUCET_USED", "this address already got test SOL");
  if (NETWORK !== "localnet") throw new WrapError("FAUCET_OFF", "the faucet only runs on localnet for now");
  const sig = await conn.requestAirdrop(to, 2 * LAMPORTS_PER_SOL);
  await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
  granted.add(to.toBase58());
  return { signature: sig, lamports: 2 * LAMPORTS_PER_SOL };
}

async function relay(body, ip) {
  const entry = new PublicKey(body.entry);
  const entryInfo = await conn.getAccountInfo(entry);
  if (!entryInfo || !entryInfo.owner.equals(q.QPT)) throw new WrapError("NO_ENTRY", "no qpt entry at that address");
  const smartWallet = q.wallet(entry);
  const instructions = body.instructions.map(ixFromJson);
  const unitPrice = BigInt(body.unitPrice ?? 0);
  if (unitPrice < MIN_UNIT_PRICE) throw new WrapError("PRICE_TOO_LOW", `priority fee ${unitPrice} µlamports/CU, at least ${MIN_UNIT_PRICE} on ${NETWORK}`);
  const heapBytes = body.heapBytes ? Number(body.heapBytes) : null;
  checkRelayRequest(instructions, { smartWallet, relayer: relayer.publicKey, unitPrice });

  const signature = Buffer.from(body.signature, "base64");
  const expiresAtSlot = BigInt(body.expiresAtSlot);
  if (BigInt(await conn.getSlot("confirmed")) > expiresAtSlot) throw new WrapError("EXPIRED", "the signed request has expired; sign again");
  if (OFFCHAIN_VERIFY) {
    // The same check qpt runs, before anything is spent (lookup tables, simulation, fees).
    const e = q.decodeEntry(entryInfo.data);
    const preparedKey = entryInfo.data.subarray(8 + 32 + 8, 8 + 32 + 8 + net.qpt.keyLen);
    const message = q.executeMessage(entry, e.nonce, expiresAtSlot, instructions);
    if (!verifyPrepared(preparedKey, signature, message)) {
      throw new WrapError("BAD_SIGNATURE", "the Falcon signature doesn't match this entry's key, nonce and instructions");
    }
  }
  const executeIx = q.executePq(entry, signature, expiresAtSlot, instructions);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const outer = (unitLimit) => outerTransaction({ executeIx, unitLimit, unitPrice, heapBytes, payer: relayer.publicKey, blockhash, lastValidBlockHeight });

  // Legacy if it fits, otherwise v0 with one of the relayer's lookup tables holding execute_pq's accounts.
  let table = null;
  const build = (unitLimit) => {
    const message = new TransactionMessage({ payerKey: relayer.publicKey, recentBlockhash: blockhash, instructions: outer(unitLimit).instructions });
    const tx = new VersionedTransaction(table ? message.compileToV0Message([table]) : message.compileToLegacyMessage());
    let bytes;
    try {
      bytes = 1 + 64 + tx.message.serialize().length;
    } catch {
      bytes = Infinity; // web3.js can't even encode a v0 message this large
    }
    if (bytes > MAX_LEGACY_BYTES) {
      const size = Number.isFinite(bytes) ? `${bytes} bytes` : "too large to encode";
      throw new WrapError("TOO_LARGE", `the wrapped transaction is ${size}${table ? " even with a lookup table" : ""}, over Solana's ${MAX_LEGACY_BYTES}-byte limit`);
    }
    return { tx, bytes };
  };
  const legacySize = 1 + 64 + outer(MAX_UNITS).compileMessage().serialize().length;
  if (legacySize > MAX_LEGACY_BYTES && body.requireLegacy) {
    // signTransaction for a legacy dApp transaction: wallet adapters read the result back as legacy.
    throw new WrapError("TOO_LARGE", `the wrapped transaction is ${legacySize} bytes; it needs a lookup table, which a legacy signTransaction result can't use`);
  }
  if (legacySize > MAX_LEGACY_BYTES) {
    // Size it with a stand-in table first, so nothing is spent on a table for a request that can't fit.
    const addresses = executeIx.keys.map((k) => k.pubkey).filter((k) => !k.equals(relayer.publicKey));
    table = new AddressLookupTableAccount({ key: PublicKey.default, state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses } });
    build(MAX_UNITS);
    table = await lookupTableFor(addresses, ip);
  }

  // Simulate at the maximum limit to learn the cost (and catch a bad signature for free), then size the limit.
  const sim = await conn.simulateTransaction(build(MAX_UNITS).tx, { sigVerify: false, replaceRecentBlockhash: false });
  if (sim.value.err) {
    throw Object.assign(new WrapError("SIMULATION_FAILED", `simulation failed: ${JSON.stringify(sim.value.err)}`), { logs: sim.value.logs });
  }
  const unitLimit = Math.min(MAX_UNITS, Math.ceil(sim.value.unitsConsumed * 1.1) + 1_000);
  const { tx, bytes } = build(unitLimit);
  tx.sign([relayer]);
  const wire = Buffer.from(tx.serialize());
  const format = table ? "v0 + lookup table" : "legacy";
  if (body.mode === "sign") return { transaction: wire.toString("base64"), units: sim.value.unitsConsumed, unitLimit, bytes, format };

  const sig = await conn.sendRawTransaction(wire, { skipPreflight: true });
  const confirmation = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (confirmation.value.err) throw new WrapError("FAILED_ON_CHAIN", `transaction ${sig} failed: ${JSON.stringify(confirmation.value.err)}`);
  const landed = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  return { signature: sig, units: landed?.meta?.computeUnitsConsumed ?? null, unitLimit, bytes, format, explorer: net.explorer(sig) };
}

// ---- the relayer's address lookup tables (it owns and pays for them) ----
// One table is extended until it holds 256 addresses, then a new one starts. Extending costs rent,
// which the relayer carries (on mainnet that cost would need charging). Calls are serialized.
const tablesPath = `${KEYS}/${NETWORK}-lookup-tables.json`;
let tableKeys = existsSync(tablesPath) ? JSON.parse(readFileSync(tablesPath, "utf8")).map((k) => new PublicKey(k)) : [];
let tableQueue = Promise.resolve();
// Each IP may add at most 64 new addresses an hour (rent the relayer pays until it closes the table).
const tableBudget = new Map(); // ip -> [{t, n}]
let globalTableBudget = [];
function chargeTableBudget(ip, n) {
  const now = Date.now();
  globalTableBudget = globalTableBudget.filter((x) => now - x.t < 3_600_000);
  if (globalTableBudget.reduce((a, x) => a + x.n, 0) + n > 512) throw new WrapError("RATE_LIMITED", "the relayer's lookup-table budget for this hour is used up");
  const list = (tableBudget.get(ip) ?? []).filter((x) => now - x.t < 3_600_000);
  if (list.reduce((a, x) => a + x.n, 0) + n > 64) throw new WrapError("RATE_LIMITED", "too many new lookup-table addresses from this IP");
  list.push({ t: now, n });
  tableBudget.set(ip, list);
  globalTableBudget.push({ t: now, n });
}
function lookupTableFor(addresses, ip) {
  const run = tableQueue.then(() => ensureTable([...new Map(addresses.map((a) => [a.toBase58(), a])).values()], ip));
  tableQueue = run.catch(() => {});
  return run;
}
async function sendRelayer(ixs) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: relayer.publicKey, blockhash, lastValidBlockHeight }).add(...ixs);
  tx.sign(relayer);
  const sig = await conn.sendRawTransaction(tx.serialize());
  const c = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (c.value.err) throw new Error(`lookup table transaction failed: ${JSON.stringify(c.value.err)}`);
  return (await conn.getSignatureStatus(sig)).value?.slot ?? (await conn.getSlot("confirmed"));
}
async function ensureTable(addresses, ip) {
  const tables = (await Promise.all(tableKeys.map((k) => conn.getAddressLookupTable(k)))).map((r) => r.value).filter(Boolean);
  const has = (t, a) => t.state.addresses.some((x) => x.equals(a));
  const ready = tables.find((t) => addresses.every((a) => has(t, a)));
  if (ready) return ready;
  let target = tables.at(-1);
  let missing = target ? addresses.filter((a) => !has(target, a)) : addresses;
  chargeTableBudget(ip, missing.length);
  if (!target || target.state.addresses.length + missing.length > 256) {
    // recentSlot must be in the SlotHashes sysvar: a slot that produced a block (skipped slots aren't).
    let created = null;
    for (let attempt = 0; attempt < 3 && !created; attempt++) {
      const finalized = await conn.getSlot("finalized");
      const blocks = await conn.getBlocks(Math.max(0, finalized - 30), finalized, "finalized").catch(() => []);
      const recentSlot = blocks.length ? blocks[blocks.length - 1] : finalized;
      const [createIx, key] = AddressLookupTableProgram.createLookupTable({ authority: relayer.publicKey, payer: relayer.publicKey, recentSlot });
      try {
        await sendRelayer([createIx]);
        created = key;
      } catch (e) {
        if (attempt === 2) throw e;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    const key = created;
    tableKeys.push(key);
    writeFileSync(tablesPath, JSON.stringify(tableKeys.map((k) => k.toBase58())));
    target = { key };
    missing = addresses;
  }
  let lastSlot = 0;
  for (let i = 0; i < missing.length; i += 20) {
    lastSlot = await sendRelayer([AddressLookupTableProgram.extendLookupTable({
      lookupTable: target.key, authority: relayer.publicKey, payer: relayer.publicKey, addresses: missing.slice(i, i + 20),
    })]);
  }
  // New addresses can be used from the slot after the one that added them.
  while ((await conn.getSlot("confirmed")) <= lastSlot) await new Promise((r) => setTimeout(r, 200));
  return (await conn.getAddressLookupTable(target.key)).value;
}

// ---- RPC proxy for the extension ----
const RPC_METHODS = new Set(["getAccountInfo", "getMultipleAccounts", "getBalance", "getLatestBlockhash", "getSlot", "getBlockHeight",
  "getSignatureStatuses", "getSignaturesForAddress", "getTransaction", "getTokenAccountsByOwner", "getTokenAccountBalance",
  "getMinimumBalanceForRentExemption", "getGenesisHash", "getHealth", "getVersion", "getEpochInfo", "getVoteAccounts", "getStakeMinimumDelegation", "sendTransaction", "simulateTransaction"]);
async function rpcProxy(body) {
  const calls = Array.isArray(body) ? body : [body];
  if (!calls.length || calls.length > 20) throw new WrapError("RPC_BATCH", "1 to 20 calls per request");
  for (const c of calls) if (!RPC_METHODS.has(c?.method)) throw new WrapError("RPC_METHOD", `method ${c?.method} isn't available here`);
  const res = await fetch(UPSTREAM_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, text: await res.text() };
}

// ---- HTTP ----
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
function serveStatic(res, urlPath) {
  const base = join(root, "test/dapp/dist");
  const file = normalize(join(base, urlPath.replace(/^\/dapp\/?/, "") || "index.html"));
  if (!file.startsWith(base) || !existsSync(file)) return send(res, 404, { error: "not found" });
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
}
function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" });
  res.end(JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
}
async function readBody(req) {
  let size = 0;
  const parts = [];
  for await (const part of req) {
    size += part.length;
    if (size > 64 * 1024) throw new WrapError("BODY_TOO_LARGE", "request body over 64 KB");
    parts.push(part);
  }
  return parts.length ? JSON.parse(Buffer.concat(parts).toString("utf8")) : {};
}

const routes = {
  "GET /api/info": async () => info(),
  "POST /api/seed": async (_, ip) => {
    const [max, window] = NETWORK === "localnet" ? [100, 3_600_000] : [3, 86_400_000];
    if (limited(ip, max, window)) throw new WrapError("RATE_LIMITED", "too many seed requests");
    return seed();
  },
  "POST /api/faucet": async (body, ip) => { if (limited(ip, NETWORK === "localnet" ? 100 : 3, 3_600_000)) throw new WrapError("RATE_LIMITED", "too many faucet requests"); return faucet(body); },
  "POST /api/relay": async (body, ip) => { if (limited(ip, 60, 60_000)) throw new WrapError("RATE_LIMITED", "too many requests"); return relay(body, ip); },
};

createServer(async (req, res) => {
  const ip = (TRUST_PROXY && req.headers["x-real-ip"]) || req.socket.remoteAddress;
  const path = new URL(req.url, "http://x").pathname;
  if (req.method === "OPTIONS") return send(res, 204, {});
  if (req.method === "GET" && path.startsWith("/dapp") && NETWORK === "localnet") return serveStatic(res, path);
  if (req.method === "POST" && path === "/api/rpc") {
    try {
      if (limited(ip, 600, 60_000)) throw new WrapError("RATE_LIMITED", "too many RPC requests");
      const r = await rpcProxy(await readBody(req));
      res.writeHead(r.status, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" });
      return res.end(r.text);
    } catch (e) {
      const known = e instanceof WrapError;
      return send(res, known ? 400 : 502, { jsonrpc: "2.0", id: null, error: { code: -32000, message: e.message } });
    }
  }
  const route = routes[`${req.method} ${path}`];
  if (!route) return send(res, 404, { error: "not found" });
  try {
    send(res, 200, await route(await readBody(req), ip));
  } catch (e) {
    const known = e instanceof WrapError;
    if (!known) console.error(e);
    send(res, known ? 400 : 500, { error: e.message, code: e.code ?? "INTERNAL", logs: e.logs });
  }
}).listen(PORT, HOST, () => console.log(`qwallet relayer (${NETWORK}) on http://${HOST}:${PORT}, fee payer ${relayer.publicKey.toBase58()}`));
