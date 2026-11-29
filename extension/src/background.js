// qwallet service worker: holds the accounts, answers dApps (after asking the user) and the popup.
//
// chrome.storage.local "qwallet" (no secret in clear; see vault.js):
//   network, origins (connected sites), vault { salt, iterations, check },
//   accounts[network] { ownerAddress, verifyingKey, receipt, chunkIndex, source, sealed { iv, ct } }
// Each network has its own keys, made from that network's seed pool.
import "./polyfill.js";
import { Buffer } from "buffer";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { keygen, loadFalcon } from "../../lib/falcon.js";
import { QRNG_SHOTS, buildPayment, checkRequirement, gatewayClient, runPrice, seedFromJob } from "../../lib/qpu.js";
import { NETWORKS } from "../../lib/networks.js";
import { describeInstructions, walletCore } from "../../lib/wallet.js";
import { accountAad, createVault, forget, open, remember, seal, sessionKey, unlockVault } from "./vault.js";
import { TOKEN, TOKEN_2022, ata, createAtaIdempotent, formatUnits, parseUnits, tokenLabel, transferChecked } from "../../lib/tokens.js";
import { MINT_SIZE, burnCheckedIx, createStakeIxs, createTokenIxs, deactivateIxs, delegateIxs, mintAddress, mintToIx, stakeAddress, withdrawStakeIxs } from "../../lib/actions.js";
import { SOL_MINT, swapCandidates } from "../../lib/swap.js";
import { estimateWrapped } from "../../lib/wrap.js";
import { StakeProgram } from "@solana/web3.js";
import bs58 from "bs58";

const falconReady = loadFalcon(async () => (await fetch(chrome.runtime.getURL("falcon512.wasm"))).arrayBuffer());

// Release builds offer mainnet (and devnet once it has a relayer); dev builds (--dev) add the local validator.
/* global __QW_DEV__ */
const ENABLED = __QW_DEV__ ? Object.keys(NETWORKS) : Object.keys(NETWORKS).filter((k) => k !== "localnet");
const DEFAULT_NETWORK = __QW_DEV__ ? "localnet" : "mainnet";

// ---- state ----
async function load() {
  const s = (await chrome.storage.local.get("qwallet")).qwallet ?? {};
  if (!ENABLED.includes(s.network)) s.network = DEFAULT_NETWORK;
  s.origins ??= [];
  s.vault ??= null;
  s.accounts ??= {};
  if (s.account !== undefined) { if (s.account) s.accounts.localnet = s.account; delete s.account; } // first layout
  return s;
}
const save = (s) => chrome.storage.local.set({ qwallet: { network: s.network, origins: s.origins, vault: s.vault, accounts: s.accounts, labels: s.labels ?? {} } });
const accountOf = (s) => s.accounts[s.network] ?? null;
const isPlain = (a) => Array.isArray(a?.owner); // written by versions before the vault
const keySourceOf = (a) => (a.source === "Qpu"
  ? `${a.backendLabel ?? a.backend} (real QPU), job ${a.jobId} + 32 bytes from this browser`
  : `${a.source} pool chunk #${a.chunkIndex} + 32 bytes from this browser`);
const ownerAddress = (a) => (isPlain(a) ? Keypair.fromSecretKey(Uint8Array.from(a.owner)).publicKey.toBase58() : a.ownerAddress);

async function context() {
  const s = await load();
  const net = NETWORKS[s.network];
  const connection = new Connection(net.rpc, "confirmed");
  return { s, net, connection, core: walletCore({ net, connection }) };
}

const locked = (message = "qwallet is locked: open it and enter your password") => Object.assign(new Error(message), { code: "LOCKED" });

/** The account's secrets, decrypted for one use: { owner: Keypair, signingKey }. */
async function secrets(s, network = s.network) {
  const a = s.accounts[network];
  if (!a) throw new Error("no account on this network");
  if (isPlain(a)) throw locked("set a password first: qwallet will encrypt your keys");
  const raw = await sessionKey();
  if (!raw) throw locked();
  const plain = await open(raw, a.sealed, accountAad(network, a.ownerAddress));
  return { owner: Keypair.fromSecretKey(plain.subarray(0, 64)), signingKey: plain.subarray(64) };
}

async function vaultState(s) {
  if (!s.vault) return "none";
  return (await sessionKey()) ? "unlocked" : "locked";
}

async function view() {
  const { s, net, core, connection } = await context();
  const relayer = await core.info().then((i) => ({ ok: true, receiptReady: i.receiptReady, faucet: i.network === "localnet" }), (e) => ({ ok: false, error: e.message }));
  const a = accountOf(s);
  const base = { network: s.network, realFunds: !!net.realFunds, relayer, origins: s.origins, vault: await vaultState(s),
    plaintextKeys: Object.values(s.accounts).some(isPlain), explorerTx: net.explorer("SIG"),
    networks: Object.fromEntries(ENABLED.map((k) => [k, { label: NETWORKS[k].label, available: !!NETWORKS[k].relayer }])) };
  if (!a) return { ...base, account: null };
  const owner = new PublicKey(ownerAddress(a));
  if (base.vault !== "unlocked") return { ...base, account: { owner: owner.toBase58() } }; // the gate screens need no chain data
  if (a.pendingQpu) return { ...base, account: { owner: owner.toBase58(), pendingQpu: await pendingView(s, a, owner) } };
  let st;
  try {
    st = await core.status(owner);
  } catch (e) {
    // Show the wallet with the error rather than nothing.
    const { entry, smartWallet } = core.addresses(owner);
    return { ...base, rpcError: e.message, account: { owner: owner.toBase58(), smartWallet: smartWallet.toBase58(), entry: entry.toBase58(), registered: false,
      qday: false, offCurve: !PublicKey.isOnCurve(smartWallet.toBytes()), walletLamports: 0, walletSol: 0, ownerSol: 0,
      keySource: keySourceOf(a), receipt: a.receipt, rpc: net.rpc } };
  }
  return { ...base, account: {
    owner: owner.toBase58(), smartWallet: st.smartWallet.toBase58(), entry: st.entry.toBase58(), registered: st.registered, qday: st.qday,
    offCurve: !PublicKey.isOnCurve(st.smartWallet.toBytes()), walletLamports: st.walletLamports,
    index: st.index, registeredSlot: st.registeredSlot, walletSol: st.walletLamports / LAMPORTS_PER_SOL, ownerSol: st.ownerLamports / LAMPORTS_PER_SOL,
    ownerLamports: st.ownerLamports, registerLamports: st.registered ? 0 : await registerLamports(net, connection).catch(() => 8_710_000),
    keySource: keySourceOf(a), receipt: a.receipt, rpc: net.rpc,
  } };
}

// ---- seeding the key on a real QPU (bb84 Quantum Gateway) ----
const gatewayOf = (net) => (net.gateway ? gatewayClient(net.gateway) : null);
async function pendingView(s, a, owner) {
  const { connection } = await context();
  const p = a.pendingQpu;
  const [lamports, usdc] = await Promise.all([
    connection.getBalance(owner).catch(() => null),
    connection.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(p.asset) }).then(
      (r) => r.value.reduce((sum, x) => sum + BigInt(x.account.data.parsed.info.tokenAmount.amount), 0n), () => null),
  ]);
  return { ...p, ownerSol: lamports === null ? null : lamports / LAMPORTS_PER_SOL, balance: usdc === null ? null : usdc.toString(),
    balanceDisplay: usdc === null ? "?" : formatUnits(usdc, p.decimals), enough: usdc !== null && usdc >= BigInt(p.price) };
}

/** Finishes a QPU-seeded account from a completed job: checks, seed, Falcon key, sealed with the owner key. */
async function finishQpu(s, net, a, job) {
  await falconReady;
  const { connection, core } = await context();
  const raw = await sessionKey();
  if (!raw) throw locked();
  const receiptAddress = job.result?.receipt?.onchain?.receipt;
  const receiptAccount = receiptAddress ? await connection.getAccountInfo(new PublicKey(receiptAddress)) : null;
  const own32 = crypto.getRandomValues(new Uint8Array(32));
  const seeded = seedFromJob(job, { backend: a.pendingQpu.backend, receiptAccount, qproof: core.q.QPROOF, own32 });
  const { signingKey, verifyingKey } = keygen(seeded.seed);
  const { owner } = await secrets(s);
  s.accounts[s.network] = { ownerAddress: a.ownerAddress, verifyingKey: [...verifyingKey], receipt: seeded.receipt, source: "Qpu",
    backend: a.pendingQpu.backend, backendLabel: a.pendingQpu.label, jobId: seeded.jobId, qpuShots: seeded.shots,
    sealed: await seal(raw, new Uint8Array([...owner.secretKey, ...signingKey]), accountAad(s.network, a.ownerAddress)) };
  await save(s);
}

// ---- popup actions ----
const popup = {
  view,
  /** First password: creates the vault and encrypts any keys stored in clear by older versions. */
  async setPassword({ password }) {
    const s = await load();
    if (s.vault) throw new Error("a password is already set");
    const { vault, raw } = await createVault(password);
    for (const [network, a] of Object.entries(s.accounts)) {
      if (!isPlain(a)) continue;
      const owner = Keypair.fromSecretKey(Uint8Array.from(a.owner));
      const plain = new Uint8Array([...owner.secretKey, ...a.signingKey]);
      const address = owner.publicKey.toBase58();
      s.accounts[network] = { ownerAddress: address, verifyingKey: a.verifyingKey, receipt: a.receipt, chunkIndex: a.chunkIndex, source: a.source,
        sealed: await seal(raw, plain, accountAad(network, address)) };
    }
    s.vault = vault;
    await save(s);
    await remember(raw);
    return view();
  },
  async unlock({ password }) {
    const s = await load();
    if (!s.vault) throw new Error("no password set yet");
    await remember(await unlockVault(s.vault, password));
    return view();
  },
  /**
   * The owner key's private key, for importing into another wallet. Asks for the password again even when
   * unlocked, and returns only the owner key (the Falcon key stays in QWallet; it's in the encrypted backup).
   */
  async exportOwnerKey({ password }) {
    const s = await load();
    if (!s.vault) throw new Error("set a password first");
    const a = accountOf(s);
    if (!a || isPlain(a)) throw new Error("no account on this network");
    const raw = await unlockVault(s.vault, password); // throws "wrong password"
    const plain = await open(raw, a.sealed, accountAad(s.network, a.ownerAddress));
    const owner = Keypair.fromSecretKey(plain.subarray(0, 64));
    if (owner.publicKey.toBase58() !== a.ownerAddress) throw new Error("the stored key doesn't match this account");
    return { address: a.ownerAddress, base58: bs58.encode(owner.secretKey), json: JSON.stringify([...owner.secretKey]) };
  },
  async lock() {
    await forget();
    return view();
  },
  /** QPU backends the gateway offers for seeding, with the price of the QRNG run. */
  async qpuOptions() {
    const { net } = await context();
    const g = gatewayOf(net);
    if (!g) return { available: false };
    const [info, backends] = await Promise.all([g.info(), g.backends()]);
    const pay = info.payment;
    return { available: true, gateway: net.gateway, shots: QRNG_SHOTS, symbol: pay.symbol, network: info.network,
      backends: backends.filter((b) => b.data === "qpu").map((b) => ({
        id: b.id, label: b.live ? `${b.live.vendor} ${b.live.name}` : b.id, qubits: b.live?.qubits, online: !!b.live?.online && !b.paused,
        status: b.paused ? "paused" : b.live?.status ?? "unknown", queue: b.live?.queue, price: runPrice(b).toString(),
        priceDisplay: `${formatUnits(runPrice(b), pay.decimals)} ${pay.symbol}` })) };
  },
  async createAccount({ source = "pool", backend } = {}) {
    await falconReady;
    const { s, net, core } = await context();
    if (accountOf(s)) throw new Error("an account already exists on this network");
    const raw = await sessionKey();
    if (!s.vault || !raw) throw locked("unlock qwallet (or set a password) before creating an account");
    if (source === "qpu") {
      // The owner key first: it pays the gateway in USDC. The Falcon key comes from the QPU job.
      const options = await popup.qpuOptions();
      const b = options.backends?.find((x) => x.id === backend);
      if (!b) throw new Error("choose a QPU backend");
      const info = await gatewayOf(net).info();
      const owner = Keypair.generate();
      const address = owner.publicKey.toBase58();
      s.accounts[s.network] = { ownerAddress: address, source: "Qpu-pending",
        pendingQpu: { backend: b.id, label: b.label, asset: info.payment.asset, decimals: info.payment.decimals, symbol: info.payment.symbol,
          price: b.price, priceDisplay: b.priceDisplay, gateway: net.gateway, shots: QRNG_SHOTS },
        sealed: await seal(raw, new Uint8Array(owner.secretKey), accountAad(s.network, address)) };
      await save(s);
      return view();
    }
    const k = await core.newFalconKey();
    const owner = Keypair.generate();
    const address = owner.publicKey.toBase58();
    s.accounts[s.network] = { ownerAddress: address, verifyingKey: [...k.verifyingKey], receipt: k.receipt, chunkIndex: k.chunkIndex, source: k.source,
      sealed: await seal(raw, new Uint8Array([...owner.secretKey, ...k.signingKey]), accountAad(s.network, address)) };
    await save(s);
    return view();
  },
  /** Quotes, pays (owner key signs the USDC transfer) and starts the QPU run; polls with qpuPoll. */
  async qpuRun() {
    const { s, net, connection } = await context();
    const a = accountOf(s);
    if (!a?.pendingQpu || a.pendingQpu.jobId) throw new Error("no QPU run waiting to start");
    const g = gatewayOf(net);
    const quote = await g.quote(a.pendingQpu.backend);
    if (BigInt(quote.price.amount) > BigInt(a.pendingQpu.price) * 11n / 10n) throw new Error("the price went up by more than 10%; choose again");
    const challenge = await g.challenge(quote.pay_url);
    const requirement = checkRequirement(challenge, quote);
    const { owner } = await secrets(s);
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    const header = buildPayment({ requirement, resource: challenge.resource, owner, blockhash, decimals: quote.price.decimals });
    const job = await g.pay(quote.pay_url, header);
    a.pendingQpu = { ...a.pendingQpu, jobId: job.id, quoteId: quote.id, paid: quote.price.display, startedAt: Date.now(), error: null };
    await save(s);
    if (job.status === "completed") await finishQpu(s, net, a, job);
    return view();
  },
  async qpuPoll() {
    const { s, net } = await context();
    const a = accountOf(s);
    if (!a?.pendingQpu?.jobId) return view();
    const job = await gatewayOf(net).job(a.pendingQpu.jobId);
    if (job.status === "completed") await finishQpu(s, net, a, job);
    else if (job.status === "failed") { a.pendingQpu.error = job.error ?? "the QPU job failed"; await save(s); }
    return view();
  },
  /** Gives up on the QPU and uses the relayer's free seed pool instead (keeps the owner key). */
  async qpuUsePool() {
    await falconReady;
    const { s, core } = await context();
    const a = accountOf(s);
    if (!a?.pendingQpu) throw new Error("no QPU run pending");
    if (a.pendingQpu.jobId) throw new Error("a QPU run is already paid; wait for it");
    const raw = await sessionKey();
    if (!raw) throw locked();
    const { owner } = await secrets(s);
    const k = await core.newFalconKey();
    s.accounts[s.network] = { ownerAddress: a.ownerAddress, verifyingKey: [...k.verifyingKey], receipt: k.receipt, chunkIndex: k.chunkIndex, source: k.source,
      sealed: await seal(raw, new Uint8Array([...owner.secretKey, ...k.signingKey]), accountAad(s.network, a.ownerAddress)) };
    await save(s);
    return view();
  },
  async faucet() {
    const { s, core } = await context();
    await core.faucet(ownerAddress(accountOf(s)));
    return view();
  },
  async register() {
    const { s, core } = await context();
    const { owner } = await secrets(s);
    await core.sendOwner(owner, [core.registerIx(owner.publicKey, Uint8Array.from(accountOf(s).verifyingKey), accountOf(s).receipt)]);
    return view();
  },
  async fund({ sol }) {
    const { s, core } = await context();
    const { owner } = await secrets(s);
    const { smartWallet } = core.addresses(owner.publicKey);
    await core.sendOwner(owner, [SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: smartWallet, lamports: Math.round(Number(sol) * LAMPORTS_PER_SOL) })]);
    return view();
  },
  async enableQday() {
    const { s, core } = await context();
    const { owner } = await secrets(s);
    await core.sendOwner(owner, [core.enableQdayIx(owner.publicKey)]);
    return view();
  },
  /** SOL and token balances of the quantum wallet (SPL Token and Token-2022). */
  async assets() {
    const { s, connection, core } = await context();
    const a = accountOf(s);
    if (!a) return { lamports: 0, tokens: [] };
    const { smartWallet } = core.addresses(new PublicKey(ownerAddress(a)));
    const [lamports, ...lists] = await Promise.all([
      connection.getBalance(smartWallet),
      ...[TOKEN, TOKEN_2022].map((programId) => connection.getParsedTokenAccountsByOwner(smartWallet, { programId }).then((r) => r.value, () => [])),
    ]);
    const byMint = new Map();
    for (const { pubkey, account } of lists.flat()) {
      const info = account.data.parsed.info;
      const t = byMint.get(info.mint) ?? { mint: info.mint, program: account.owner.toBase58(), decimals: info.tokenAmount.decimals, raw: 0n, accounts: [] };
      t.raw += BigInt(info.tokenAmount.amount);
      t.accounts.push({ address: pubkey.toBase58(), raw: info.tokenAmount.amount });
      byMint.set(info.mint, t);
    }
    const mints = [...byMint.keys()];
    const mintInfos = mints.length ? await connection.getMultipleParsedAccounts(mints.map((m) => new PublicKey(m))).then((r) => r.value, () => []) : [];
    const authority = new Map(mints.map((m, i) => [m, mintInfos[i]?.data?.parsed?.info?.mintAuthority ?? null]));
    const labels = s.labels ?? {};
    const tokens = [...byMint.values()].map((t) => ({ ...tokenLabel(t.mint), ...(labels[t.mint] ? { symbol: labels[t.mint], name: `${labels[t.mint]} (your label)` } : {}),
      mint: t.mint, program: t.program, decimals: t.decimals, raw: t.raw.toString(), amount: formatUnits(t.raw, t.decimals),
      mintedByYou: authority.get(t.mint) === smartWallet.toBase58(), emptyAccounts: t.accounts.filter((x) => x.raw === "0").length }))
      .sort((x, y) => (BigInt(y.raw) > BigInt(x.raw) ? 1 : -1));
    return { lamports, sol: formatUnits(lamports, 9), tokens };
  },

  /** The quantum wallet's recent transactions with the SOL and token change for it. */
  async activity() {
    const { s, connection, core } = await context();
    const a = accountOf(s);
    if (!a) return [];
    const { smartWallet } = core.addresses(new PublicKey(ownerAddress(a)));
    const me = smartWallet.toBase58();
    const sigs = await connection.getSignaturesForAddress(smartWallet, { limit: 8 });
    // Match results by signature: a JSON-RPC batch may come back in any order.
    const txs = sigs.length ? await connection.getParsedTransactions(sigs.map((x) => x.signature), { maxSupportedTransactionVersion: 0 }).catch(() => []) : [];
    const bySig = new Map(txs.filter(Boolean).map((t) => [t.transaction.signatures[0], t]));
    return sigs.map((sig) => {
      const tx = bySig.get(sig.signature);
      const changes = [];
      if (tx?.meta) {
        const idx = tx.transaction.message.accountKeys.findIndex((k) => k.pubkey.toBase58() === me);
        if (idx >= 0) {
          const d = BigInt(tx.meta.postBalances[idx]) - BigInt(tx.meta.preBalances[idx]);
          if (d !== 0n) changes.push({ symbol: "SOL", amount: formatUnits(d, 9) });
        }
        const mine = (list) => (list ?? []).filter((b) => b.owner === me);
        const pre = new Map(mine(tx.meta.preTokenBalances).map((b) => [b.mint, BigInt(b.uiTokenAmount.amount)]));
        for (const b of mine(tx.meta.postTokenBalances)) {
          const d = BigInt(b.uiTokenAmount.amount) - (pre.get(b.mint) ?? 0n);
          if (d !== 0n) changes.push({ symbol: tokenLabel(b.mint).symbol, amount: formatUnits(d, b.uiTokenAmount.decimals) });
        }
      }
      const logs = tx?.meta?.logMessages ?? [];
      const has = (re) => logs.some((l) => re.test(l));
      const falcon = has(/\(Falcon\)/);
      // What it did: from the parsed instructions (top level and inside execute_pq). Mainnet's token program
      // doesn't log instruction names, so logs are only used for DEX swaps.
      const ops = new Set([...(tx?.transaction.message.instructions ?? []), ...(tx?.meta?.innerInstructions ?? []).flatMap((x) => x.instructions)]
        .filter((i) => i.parsed?.type).map((i) => `${i.program}:${i.parsed.type}`));
      const op = (...names) => names.some((n) => ops.has(n));
      const kind = has(/Instruction: (Swap|SwapV2|SwapBaseIn|SwapBaseOut|Route|SharedAccountsRoute|ExactOutRoute)\b/) ? "Swapped"
        : op("spl-token:initializeMint", "spl-token:initializeMint2") ? "Created a token"
        : op("spl-token:mintTo", "spl-token:mintToChecked") ? "Minted"
        : op("spl-token:burn", "spl-token:burnChecked") ? "Burned"
        : op("stake:delegate", "stake:initializeChecked", "stake:initialize") ? "Staked"
        : op("stake:deactivate") ? "Unstaked" : op("stake:withdraw") ? "Withdrew stake"
        : op("spl-token:closeAccount") && !changes.some((c) => c.symbol !== "SOL") ? "Cleaned up" : null;
      return { signature: sig.signature, time: sig.blockTime, ok: !sig.err, memo: sig.memo, falcon, kind, changes };
    });
  },

  /** Builds a send from the quantum wallet (as a dApp would) and returns what will be signed, for review. */
  async prepareSend({ asset, to, amount }) {
    await falconReady;
    const { s, connection, core } = await context();
    const a = accountOf(s);
    const owner = new PublicKey(ownerAddress(a));
    const { smartWallet } = core.addresses(owner);
    let dest;
    try { dest = new PublicKey(String(to).trim()); } catch { throw new Error("that isn't a Solana address"); }
    if (dest.equals(smartWallet)) throw new Error("that's this wallet's own address");
    const ixs = [];
    let summary;
    let createsAccount = false;
    if (asset === "SOL") {
      const lamports = parseUnits(amount, 9);
      ixs.push(SystemProgram.transfer({ fromPubkey: smartWallet, toPubkey: dest, lamports }));
      summary = { symbol: "SOL", amount: formatUnits(lamports, 9) };
    } else {
      const mint = new PublicKey(asset);
      const mintInfo = await connection.getParsedAccountInfo(mint);
      const program = mintInfo.value?.owner;
      if (!program || !(program.equals(TOKEN) || program.equals(TOKEN_2022))) throw new Error("unknown token");
      const decimals = mintInfo.value.data.parsed.info.decimals;
      const raw = parseUnits(amount, decimals);
      const held = (await connection.getParsedTokenAccountsByOwner(smartWallet, { mint })).value
        .map((x) => ({ address: x.pubkey, raw: BigInt(x.account.data.parsed.info.tokenAmount.amount) })).sort((x, y) => (y.raw > x.raw ? 1 : -1));
      if (!held.length || held[0].raw < raw) throw new Error("not enough of this token in one token account");
      // The recipient may be a wallet (send to its associated token account) or a token account itself.
      const destInfo = await connection.getParsedAccountInfo(dest);
      let destTokenAccount;
      if (destInfo.value?.owner.equals(program) && destInfo.value.data.parsed?.info?.mint === mint.toBase58()) {
        destTokenAccount = dest;
      } else {
        destTokenAccount = ata(dest, mint, program);
        if (!(await connection.getAccountInfo(destTokenAccount))) {
          ixs.push(createAtaIdempotent(smartWallet, dest, mint, program));
          createsAccount = true;
        }
      }
      ixs.push(transferChecked(held[0].address, mint, destTokenAccount, smartWallet, raw, decimals, program));
      summary = { symbol: tokenLabel(mint.toBase58()).symbol, amount: formatUnits(raw, decimals) };
    }
    const { blockhash } = await connection.getLatestBlockhash();
    const bytes = new Transaction({ feePayer: smartWallet, recentBlockhash: blockhash }).add(...ixs)
      .serialize({ requireAllSignatures: false, verifySignatures: false });
    const plan = await core.plan(bytes, owner);
    const repay = plan.instructions[plan.instructions.length - 1];
    const feeLamports = Buffer.from(repay.data).readBigUInt64LE(4);
    const id = String(nextSend++);
    pendingSends.set(id, { network: s.network, plan, owner });
    return { id, to: dest.toBase58(), ...summary, createsAccount, rentLamports: createsAccount ? await connection.getMinimumBalanceForRentExemption(165) : 0,
      fee: formatUnits(feeLamports, 9), steps: describeInstructions(plan.instructions, plan.smartWallet) };
  },
  async confirmSend({ id }) {
    const p = pendingSends.get(id);
    pendingSends.delete(id);
    if (!p) throw new Error("this send expired; review it again");
    const { s, core } = await context();
    if (s.network !== p.network) throw new Error("the network changed; review it again");
    const { signingKey } = await secrets(s);
    const r = await core.signAndRelay(p.plan, { owner: p.owner, signingKey, mode: "send" });
    return { signature: r.signature, explorer: r.explorer, units: r.units };
  },

  // ---- more actions: each builds instructions for the quantum wallet, then the same review → confirm path ----
  async prepareCreateToken({ symbol, decimals, supply }) {
    const { s, connection, core, wallet, owner } = await walletContext();
    const d = Number(decimals);
    if (!Number.isInteger(d) || d < 0 || d > 9) throw new Error("decimals: 0 to 9");
    const raw = parseUnits(supply, d);
    let n = 0;
    while (n < 50 && (await connection.getAccountInfo(await mintAddress(wallet, n)))) n++;
    const rent = await connection.getMinimumBalanceForRentExemption(MINT_SIZE);
    const { mint, ixs } = await createTokenIxs({ wallet, n, decimals: d, supply: raw, rentLamports: rent });
    const label = String(symbol ?? "").trim().slice(0, 10);
    return stage(s, core, owner, ixs, { title: "Create a token", headline: `${formatUnits(raw, d)} ${label || "new token"}`,
      rows: [["Mint address", mint.toBase58()], ["Mint authority", "your quantum wallet (Falcon-512)"], ["Freeze authority", "none"],
        ["Rent", `${formatUnits(BigInt(rent) + 2039280n, 9)} SOL for the mint and your token account`]],
      after: (st) => { if (label) { st.labels = { ...(st.labels ?? {}), [mint.toBase58()]: label }; } } });
  },
  async prepareMint({ mint, amount }) {
    const { s, connection, core, wallet, owner } = await walletContext();
    const m = new PublicKey(mint);
    const info = (await connection.getParsedAccountInfo(m)).value;
    if (info?.data?.parsed?.info?.mintAuthority !== wallet.toBase58()) throw new Error("this wallet isn't the token's mint authority");
    const program = info.owner;
    const decimals = info.data.parsed.info.decimals;
    const raw = parseUnits(amount, decimals);
    const ixs = [createAtaIdempotent(wallet, wallet, m, program), mintToIx({ mint: m, to: ata(wallet, m, program), authority: wallet, amount: raw, program })];
    return stage(s, core, owner, ixs, { title: "Mint more", headline: `${formatUnits(raw, decimals)} ${tokenLabel(mint).symbol}`, rows: [["Signed by", "the mint authority: your Falcon-512 key"]] });
  },
  async prepareBurn({ mint, amount }) {
    const { s, connection, core, wallet, owner } = await walletContext();
    const m = new PublicKey(mint);
    const info = (await connection.getParsedAccountInfo(m)).value;
    const program = info.owner, decimals = info.data.parsed.info.decimals;
    const raw = parseUnits(amount, decimals);
    const held = (await connection.getParsedTokenAccountsByOwner(wallet, { mint: m })).value.map((x) => ({ address: x.pubkey, raw: BigInt(x.account.data.parsed.info.tokenAmount.amount) })).sort((x, y) => (y.raw > x.raw ? 1 : -1));
    if (!held.length || held[0].raw < raw) throw new Error("not enough of this token in one token account");
    return stage(s, core, owner, [burnCheckedIx({ account: held[0].address, mint: m, owner: wallet, amount: raw, decimals, program })],
      { title: "Burn tokens", headline: `${formatUnits(raw, decimals)} ${tokenLabel(mint).symbol}`, rows: [["Effect", "removes them from the supply for good"]] });
  },
  // ---- staking (native): stake accounts at seed addresses qs0, qs1, … owned by the quantum wallet ----
  async validators() {
    const { connection } = await context();
    const { current } = await connection.getVoteAccounts();
    return current.sort((a, b) => b.activatedStake - a.activatedStake).slice(0, 25)
      .map((v) => ({ vote: v.votePubkey, commission: v.commission, stakeSol: Math.round(v.activatedStake / 1e9) }));
  },
  async stakeAccounts() {
    const { connection, wallet } = await walletContext();
    const addrs = await Promise.all([...Array(10).keys()].map((n) => stakeAddress(wallet, n)));
    const [infos, epoch] = await Promise.all([connection.getMultipleParsedAccounts(addrs).then((r) => r.value), connection.getEpochInfo()]);
    const MAX = "18446744073709551615";
    return infos.map((info, n) => {
      if (!info) return null;
      const st = info.data.parsed?.info?.stake?.delegation;
      const act = st ? Number(st.activationEpoch) : null, deact = st ? st.deactivationEpoch : null;
      const state = !st ? "not delegated" : deact !== MAX ? (Number(deact) < epoch.epoch ? "inactive" : "deactivating")
        : act >= epoch.epoch ? "activating" : "active";
      return { n, address: addrs[n].toBase58(), lamports: info.lamports, sol: formatUnits(info.lamports, 9), voter: st?.voter ?? null, state };
    }).filter(Boolean);
  },
  async prepareStake({ vote, amount }) {
    const { s, connection, core, wallet, owner } = await walletContext();
    let voter;
    try { voter = new PublicKey(String(vote).trim()); } catch { throw new Error("choose a validator"); }
    const lamports = parseUnits(amount, 9);
    const minimum = BigInt(await connection.getStakeMinimumDelegation().then((r) => r.value ?? r, () => 1));
    if (lamports < minimum) throw new Error(`this network's minimum stake is ${formatUnits(minimum, 9)} SOL`);
    const rent = BigInt(await connection.getMinimumBalanceForRentExemption(StakeProgram.space));
    let n = 0;
    while (n < 10 && (await connection.getAccountInfo(await stakeAddress(wallet, n)))) n++;
    if (n === 10) throw new Error("10 stake accounts already; withdraw one first");
    const { stake, ixs } = await createStakeIxs({ wallet, n, lamports: Number(lamports + rent) }); // web3.js wants a number here
    return stage(s, core, owner, [...ixs, ...delegateIxs({ stake, wallet, vote: voter })], { title: "Stake SOL", headline: `${formatUnits(lamports, 9)} SOL`,
      rows: [["Validator", voter.toBase58()], ["Stake account", `${stake.toBase58()} (+${formatUnits(rent, 9)} SOL rent, returned on withdraw)`],
        ["Stake and withdraw authority", "your quantum wallet (Falcon-512)"], ["Earns rewards", "from the next epoch, about 2 days"]] });
  },
  async prepareUnstake({ address }) {
    const { s, core, wallet, owner } = await walletContext();
    return stage(s, core, owner, deactivateIxs({ stake: new PublicKey(address), wallet }), { title: "Unstake", headline: "Deactivate stake",
      rows: [["Stake account", address], ["Then", "withdraw once it's inactive (after the current epoch)"]] });
  },
  async prepareWithdrawStake({ address }) {
    const { s, connection, core, wallet, owner } = await walletContext();
    const lamports = await connection.getBalance(new PublicKey(address));
    return stage(s, core, owner, withdrawStakeIxs({ stake: new PublicKey(address), wallet, lamports }), { title: "Withdraw stake",
      headline: `${formatUnits(lamports, 9)} SOL`, rows: [["From stake account", address]] });
  },

  /** Swap through Jupiter or Raydium: tries route variants until the wrapped transaction fits. Mainnet only. */
  async prepareSwap({ input, output, amount, slippageBps = 50 }) {
    const { s, net, connection, core, wallet, owner } = await walletContext();
    if (!net.realFunds) throw new Error("swaps use mainnet liquidity (Jupiter, Raydium): switch to mainnet");
    if (input === output) throw new Error("choose two different tokens");
    const decimalsOf = async (mint) => (mint === SOL_MINT ? 9 : (await connection.getParsedAccountInfo(new PublicKey(mint))).value?.data?.parsed?.info?.decimals);
    const [inDec, outDec] = await Promise.all([decimalsOf(input), decimalsOf(output)]);
    if (inDec === undefined || outDec === undefined) throw new Error("unknown token");
    const raw = parseUnits(amount, inDec);
    const tried = [];
    for (const candidate of swapCandidates({ input, output, amount: raw, slippageBps, wallet: wallet.toBase58() })) {
      let c;
      try { c = await candidate(); } catch (e) { tried.push(e.message.slice(0, 80)); continue; }
      const plan = await core.plan(c.bytes, owner).catch((e) => { tried.push(`${c.label}: ${e.message}`); return null; });
      if (!plan) continue;
      const size = estimateWrapped({ q: core.q, entry: core.addresses(owner).entry, wallet, relayer: new PublicKey(plan.relayer), instructions: plan.dappInstructions, unitPrice: plan.unitPrice });
      if (!size.fits) { tried.push(`${c.label} (${c.route}): ${size.best} B wrapped, over 1,232`); continue; }
      const sym = (m) => (m === SOL_MINT ? "SOL" : tokenLabel(m).symbol);
      return storePlan(s, plan, owner, { title: "Swap", headline: `${formatUnits(raw, inDec)} ${sym(input)} → ${formatUnits(c.outAmount, outDec)} ${sym(output)}`,
        rows: [["Route", c.route === c.source ? c.source : `${c.source}: ${c.route}`], ["Minimum received", `${formatUnits(c.minOut, outDec)} ${sym(output)} (slippage ${slippageBps / 100}%)`],
          ...(c.priceImpactPct ? [["Price impact", `${(Number(c.priceImpactPct) * (c.source === "Jupiter" ? 100 : 1)).toFixed(3)}%`]] : []),
          ["Size", `${size.best} of 1,232 bytes`]] });
    }
    throw new Error(`no route fits a quantum-wallet transaction yet: ${tried.join(" · ")}`);
  },
  async confirmOp({ id }) {
    const p = pendingSends.get(id);
    pendingSends.delete(id);
    if (!p) throw new Error("this expired; review it again");
    const { s, core } = await context();
    if (s.network !== p.network) throw new Error("the network changed; review it again");
    const { signingKey } = await secrets(s);
    const r = await core.signAndRelay(p.plan, { owner: p.owner, signingKey, mode: "send" });
    if (p.after) { p.after(s); await save(s); }
    return { signature: r.signature, explorer: r.explorer, units: r.units };
  },

  // ---- backup ----
  async exportBackup() {
    const s = await load();
    if (!s.vault) throw new Error("set a password first");
    if (Object.values(s.accounts).some(isPlain)) throw new Error("some keys aren't encrypted yet");
    return JSON.stringify({ format: "qwallet-backup-v1", createdAt: new Date().toISOString(), note: "Encrypted with your QWallet password (PBKDF2-SHA256 600k, AES-256-GCM). Keep it safe: with the password it controls your quantum wallets.",
      vault: s.vault, accounts: s.accounts, labels: s.labels ?? {} }, null, 1);
  },
  async importBackup({ json, password }) {
    const s = await load();
    if (s.vault && Object.keys(s.accounts).length) throw new Error("this browser already has a QWallet; restore into a fresh profile");
    let b;
    try { b = JSON.parse(json); } catch { throw new Error("that isn't a QWallet backup file"); }
    if (b?.format !== "qwallet-backup-v1" || !b.vault || !b.accounts) throw new Error("that isn't a QWallet backup file");
    const raw = await unlockVault(b.vault, password); // throws "wrong password"
    for (const [network, a] of Object.entries(b.accounts)) await open(raw, a.sealed, accountAad(network, a.ownerAddress)); // every account opens
    s.vault = b.vault; s.accounts = b.accounts; s.labels = b.labels ?? {};
    await save(s);
    await remember(raw);
    return view();
  },

  async consoleLog() {
    const { qwalletLog = [] } = await chrome.storage.local.get("qwalletLog");
    const { s, net, core } = await context();
    return { entries: qwalletLog.slice().reverse(), status: await diagnose(s, net, core), version: chrome.runtime.getManifest().version };
  },
  async clearConsole() {
    await chrome.storage.local.set({ qwalletLog: [] });
    return popup.consoleLog();
  },

  async setNetwork({ network }) {
    if (!ENABLED.includes(network)) throw new Error(`${network} isn't available in this build`);
    if (!NETWORKS[network]?.relayer) throw new Error(`${network} has no relayer yet`);
    const s = await load();
    s.network = network;
    await save(s);
    return view();
  },
  async forgetSite({ origin }) {
    const s = await load();
    s.origins = s.origins.filter((o) => o !== origin);
    await save(s);
    return view();
  },
};

const pendingSends = new Map(); // review id -> { network, plan, owner, after }; signed only on confirm
let nextSend = 1;

async function walletContext() {
  const ctx = await context();
  const a = accountOf(ctx.s);
  if (!a || a.pendingQpu) throw new Error("no ready account on this network");
  const owner = new PublicKey(ownerAddress(a));
  return { ...ctx, owner, wallet: ctx.core.addresses(owner).smartWallet };
}
function storePlan(s, plan, owner, review) {
  const id = String(nextSend++);
  pendingSends.set(id, { network: s.network, plan, owner, after: review.after });
  const repay = plan.instructions[plan.instructions.length - 1];
  return { id, title: review.title, headline: review.headline, rows: review.rows, fee: formatUnits(Buffer.from(repay.data).readBigUInt64LE(4), 9),
    steps: describeInstructions(plan.instructions, plan.smartWallet) };
}
/** Builds the wallet's own transaction from instructions, plans the wrap, checks it fits, and stores it for confirm. */
async function stage(s, core, owner, ixs, review) {
  const { connection } = await context();
  const wallet = core.addresses(owner).smartWallet;
  const { blockhash } = await connection.getLatestBlockhash();
  const bytes = new Transaction({ feePayer: wallet, recentBlockhash: blockhash }).add(...ixs).serialize({ requireAllSignatures: false, verifySignatures: false });
  const plan = await core.plan(bytes, owner);
  const size = estimateWrapped({ q: core.q, entry: core.addresses(owner).entry, wallet, relayer: new PublicKey(plan.relayer), instructions: plan.dappInstructions, unitPrice: plan.unitPrice });
  if (!size.fits) throw new Error(`this needs ${size.best} bytes wrapped, over Solana's 1,232`);
  return storePlan(s, plan, owner, review);
}

// ---- approval windows ----
const approvals = new Map(); // id -> { request, resolve, windowId }
let nextApproval = 1;
function askUser(request) {
  const id = String(nextApproval++);
  return new Promise((resolve) => {
    approvals.set(id, { request, resolve });
    chrome.windows.create({ url: chrome.runtime.getURL(`approve.html?id=${id}`), type: "popup", width: 420, height: 660 }, (w) => {
      const a = approvals.get(id);
      if (a) a.windowId = w?.id;
    });
  });
}
chrome.windows.onRemoved.addListener((windowId) => {
  for (const [id, a] of approvals) if (a.windowId === windowId) { approvals.delete(id); a.resolve(false); }
});

// What registering costs the owner key: rent for the qpt entry account plus the fee. Entry layout:
// 8 discriminator | owner 32 | index 8 | key (keyLen) | receipt 32 | slot 8 | qday 1 | nonce 8 | bump 1.
const registerCost = new Map(); // network -> lamports
async function registerLamports(net, connection) {
  if (!registerCost.has(net.chain)) {
    const space = 8 + 32 + 8 + net.qpt.keyLen + 32 + 8 + 1 + 8 + 1;
    registerCost.set(net.chain, (await connection.getMinimumBalanceForRentExemption(space)) + 10_000);
  }
  return registerCost.get(net.chain);
}

// ---- console: a log of dApp requests and errors (no keys, passwords or transaction contents) ----
const LOG_MAX = 300;
let logQueue = Promise.resolve();
function logEvent(entry) {
  const e = { t: Date.now(), ...entry };
  (e.level === "error" ? console.error : console.log)("[QWallet]", e.text, e);
  logQueue = logQueue.then(async () => {
    const { qwalletLog = [] } = await chrome.storage.local.get("qwalletLog");
    qwalletLog.push(e);
    await chrome.storage.local.set({ qwalletLog: qwalletLog.slice(-LOG_MAX) });
  }).catch(() => {});
  return logQueue;
}

/** Where the account stands on the current network, for error messages and the console. */
async function diagnose(s, net, core) {
  const a = accountOf(s);
  const d = { network: s.network, rpc: net.rpc, relayer: net.relayer };
  if (!a) return { ...d, state: "no-account", fix: `There's no QWallet account on ${net.label} yet. Open QWallet and create one.` };
  if (isPlain(a)) return { ...d, state: "needs-password", fix: "Open QWallet and set a password first (it encrypts your keys)." };
  d.owner = a.ownerAddress;
  if (a.pendingQpu) return { ...d, state: "qpu-pending", fix: `Your Falcon key is still being made on ${a.pendingQpu.label}. Open QWallet to finish.` };
  try {
    const st = await core.status(new PublicKey(a.ownerAddress));
    Object.assign(d, { smartWallet: st.smartWallet.toBase58(), ownerSol: st.ownerLamports / LAMPORTS_PER_SOL, walletSol: st.walletLamports / LAMPORTS_PER_SOL, qday: st.qday });
    if (!st.registered) {
      const need = await registerLamports(net, new Connection(net.rpc, "confirmed")).catch(() => 8_710_000);
      return { ...d, state: "not-registered", fix: st.ownerLamports < need
        ? `Your QWallet account isn't registered on ${net.label} yet. Send about 0.02 SOL to your owner key ${a.ownerAddress} (it has ${d.ownerSol} SOL), then open QWallet and press Register.`
        : `Your QWallet account isn't registered on ${net.label} yet. Open QWallet and press Register.` };
    }
    return { ...d, state: "ready" };
  } catch (e) {
    return { ...d, state: "network-error", fix: `QWallet can't reach ${net.label} (${e.message}). Check your connection and try again.` };
  }
}

/** Opens QWallet in a small window, for a dApp request that can't go ahead until setup is finished. */
let setupWindowId = null;
async function openSetupWindow() {
  if (setupWindowId !== null && (await chrome.windows.get(setupWindowId).catch(() => null))) return chrome.windows.update(setupWindowId, { focused: true });
  const w = await chrome.windows.create({ url: chrome.runtime.getURL("popup.html?window=1"), type: "popup", width: 380, height: 640 });
  setupWindowId = w?.id ?? null;
}

// ---- dApp requests ----
const dappError = (code, message) => Object.assign(new Error(message), { code });
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function dapp(method, params, origin) {
  const { s, net, core } = await context();
  const a = accountOf(s);
  const diag = await diagnose(s, net, core);
  const ready = diag.state === "ready";
  const accountsOut = () => [{ address: core.addresses(new PublicKey(a.ownerAddress)).smartWallet.toBase58() }];
  const notReady = () => {
    logEvent({ level: "error", origin, method, text: `refused: ${diag.state}`, detail: diag });
    if (diag.state !== "network-error") openSetupWindow().catch(() => {});
    return dappError("NOT_READY", `QWallet: ${diag.fix}`);
  };

  if (method === "connect") {
    if (s.origins.includes(origin) && ready) return { accounts: accountsOut() };
    if (params.silent) return { accounts: [] };
    if (!ready) throw notReady();
    const ok = await askUser({ kind: "connect", origin, network: net.label, address: accountsOut()[0].address });
    if (!ok) throw dappError(4001, "the user rejected the connection");
    s.origins = [...new Set([...s.origins, origin])];
    await save(s);
    return { accounts: accountsOut() };
  }
  if (method === "disconnect") {
    s.origins = s.origins.filter((o) => o !== origin);
    await save(s);
    return {};
  }
  if (method === "signAndSendTransaction" || method === "signTransaction") {
    if (!s.origins.includes(origin)) throw dappError(4100, "this site isn't connected to QWallet: connect it first");
    if (!ready) throw notReady();
    if (!ready) throw dappError("NOT_READY", "no registered qwallet account on this network");
    if (params.chain && params.chain !== net.chain) throw dappError("WRONG_NETWORK", `qwallet is on ${net.chain}, the dApp asked for ${params.chain}`);
    await falconReady;
    const owner = new PublicKey(a.ownerAddress);
    const plan = await core.plan(fromB64(params.transaction), owner);
    // Refuse what can't fit before asking the user, instead of failing after they approve.
    const size = estimateWrapped({ q: core.q, entry: core.addresses(owner).entry, wallet: plan.smartWallet, relayer: new PublicKey(plan.relayer),
      instructions: plan.dappInstructions, unitPrice: plan.unitPrice });
    if (!size.fits) {
      throw dappError("TOO_LARGE", `QWallet can't send this one: as a quantum-wallet transaction it would be ${Number.isFinite(size.best) ? `${size.best} bytes` : "too large"}, `
        + "over Solana's 1,232-byte limit (the Falcon signature takes 666). Try a simpler route or a smaller trade.");
    }
    const st = await core.status(owner);
    const ok = await askUser({
      kind: method, origin, network: net.label, realFunds: !!net.realFunds, qday: st.qday, locked: !(await sessionKey()),
      steps: describeInstructions(plan.instructions, plan.smartWallet),
      dappUnits: plan.dappUnits, priority: plan.unitPrice.toString(),
    });
    if (!ok) throw dappError(4001, "the user rejected the request");
    const { signingKey } = await secrets(s); // unlocked from the approval window if it was locked
    const mode = method === "signTransaction" ? "sign" : "send";
    const r = await core.signAndRelay(plan, { owner, signingKey, mode });
    return mode === "sign" ? { transaction: r.transaction } : { signature: r.signature };
  }
  throw dappError("UNSUPPORTED", `qwallet doesn't support ${method}`);
}

// ---- messaging ----
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fromExtension = sender.id === chrome.runtime.id && sender.url?.startsWith(chrome.runtime.getURL(""));
  let work;
  if (msg.kind === "dapp" && sender.tab) {
    const origin = sender.origin;
    const p = msg.params ?? {};
    const what = { origin, method: msg.method, chain: p.chain ?? null, txBytes: p.transaction ? Math.floor(p.transaction.length * 3 / 4) : null };
    if (!(msg.method === "connect" && p.silent)) logEvent({ level: "info", ...what, text: `${msg.method} requested` });
    work = dapp(msg.method, p, origin).then((r) => {
      if (!(msg.method === "connect" && p.silent)) {
        logEvent({ level: "ok", ...what, text: r?.signature ? `sent ${r.signature}` : r?.accounts ? `connected ${r.accounts.map((x) => x.address).join(", ") || "(none)"}` : r?.transaction ? "signed (the dApp sends it)" : "done" });
      }
      return r;
    }, (e) => {
      if (e.code !== "NOT_READY") logEvent({ level: "error", ...what, text: `${e.code ?? "error"}: ${e.message}`, detail: e.logs ? { logs: e.logs.slice(-25) } : undefined });
      throw e;
    });
  } else if (msg.kind === "popup" && fromExtension && popup[msg.method]) {
    // Only method names and errors are logged here: some popup calls carry a password or a backup file.
    work = popup[msg.method](msg.params ?? {}).catch((e) => {
      if (!["unlock", "setPassword", "importBackup", "exportOwnerKey"].includes(msg.method) || e.code !== "WRONG_PASSWORD") {
        logEvent({ level: "error", source: "wallet", method: msg.method, text: `${e.code ?? "error"}: ${e.message}`, detail: e.logs ? { logs: e.logs.slice(-25) } : undefined });
      }
      throw e;
    });
  }
  else if (msg.kind === "approval-get" && fromExtension) work = Promise.resolve(approvals.get(msg.id)?.request ?? null);
  else if (msg.kind === "approval-unlock" && fromExtension) work = popup.unlock({ password: msg.password }).then(() => true);
  else if (msg.kind === "approval-decide" && fromExtension) {
    const a = approvals.get(msg.id);
    approvals.delete(msg.id);
    a?.resolve(!!msg.approved);
    if (a?.windowId) chrome.windows.remove(a.windowId).catch(() => {});
    work = Promise.resolve(true);
  } else return false;
  work.then((result) => sendResponse({ result }), (e) => sendResponse({ error: { message: e.message, code: e.code } }));
  return true;
});
