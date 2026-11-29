// qwallet operations shared by the browser extension and the Node tests.
//
// Account model (qpt):
//   owner      an Ed25519 key that registers the Falcon key and can switch Q-Day on; after Q-Day it can't move funds
//   entry      PDA ["entry", owner]: the Falcon key, registration slot, receipt, Q-Day flag, nonce
//   smart wallet  PDA ["wallet", entry]: holds the funds; the address dApps see; signs inside execute_pq
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";
import { EXECUTE_TTL_SLOTS, KEYGEN_DOMAIN, client, hash, ixToJson } from "./qpt-core.js";
import { keygen, sign } from "./falcon.js";
import { programConfig } from "./networks.js";
import { planWrap } from "./wrap.js";

/** Waits for "confirmed" by polling (no websocket: extension service workers handle them poorly). */
export async function confirmByPolling(connection, signature, lastValidBlockHeight) {
  for (;;) {
    const { value: [status] } = await connection.getSignatureStatuses([signature]);
    if (status?.err) throw new Error(`transaction ${signature} failed: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) throw new Error(`transaction ${signature} expired`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

export function walletCore({ net, connection, relayerUrl = net.relayer, fetchImpl = fetch }) {
  const q = client(programConfig(net));

  async function call(path, body) {
    const res = await fetchImpl(`${relayerUrl}${path}`, body === undefined
      ? {}
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const json = await res.json();
    if (!res.ok) throw Object.assign(new Error(json.error ?? `relayer error ${res.status}`), { code: json.code, logs: json.logs });
    return json;
  }

  const addresses = (owner) => {
    const entry = q.entry(new PublicKey(owner));
    return { entry, smartWallet: q.wallet(entry) };
  };

  return {
    q,
    info: () => call("/api/info"),
    faucet: (address) => call("/api/faucet", { address: address.toString() }),
    addresses,

    /** A Falcon key from one seed-pool chunk mixed with 32 bytes of local randomness. */
    async newFalconKey() {
      const s = await call("/api/seed", {});
      const own = crypto.getRandomValues(new Uint8Array(32));
      const seed = hash(KEYGEN_DOMAIN, Buffer.from(s.chunk, "hex"), own);
      const { signingKey, verifyingKey } = keygen(seed);
      return { signingKey, verifyingKey, receipt: s.receipt, chunkIndex: s.index, source: s.source, backend: s.backend };
    },

    /** Entry state, or null if the owner hasn't registered. */
    async status(owner) {
      const { entry, smartWallet } = addresses(owner);
      const [entryInfo, walletLamports, ownerLamports] = await Promise.all([
        connection.getAccountInfo(entry), connection.getBalance(smartWallet), connection.getBalance(new PublicKey(owner)),
      ]);
      const decoded = entryInfo ? q.decodeEntry(entryInfo.data) : null;
      return { entry, smartWallet, registered: !!decoded, qday: decoded?.qday ?? false, nonce: decoded?.nonce ?? null,
        index: decoded?.index ?? null, registeredSlot: decoded?.registeredSlot ?? null, walletLamports, ownerLamports };
    },

    /** Owner-signed setup transactions (register, Q-Day, funding the smart wallet). */
    async sendOwner(ownerKeypair, instructions) {
      const tx = new Transaction().add(...instructions);
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      tx.feePayer = ownerKeypair.publicKey;
      tx.recentBlockhash = blockhash;
      tx.sign(ownerKeypair);
      const sig = await connection.sendRawTransaction(tx.serialize());
      await confirmByPolling(connection, sig, lastValidBlockHeight);
      return sig;
    },
    registerIx: (owner, verifyingKey, receipt) => q.register(new PublicKey(owner), Buffer.from(verifyingKey), new PublicKey(receipt)),
    enableQdayIx: (owner) => q.enableQday(new PublicKey(owner)),

    /** Reads a dApp transaction and prepares what gets signed (see wrap.js). */
    async plan(txBytes, owner) {
      const info = await call("/api/info");
      const { smartWallet } = addresses(owner);
      const plan = await planWrap(connection, txBytes, { smartWallet, relayer: new PublicKey(info.relayer), qptProgram: q.QPT,
        minUnitPrice: BigInt(info.minUnitPrice ?? 0) });
      return { ...plan, smartWallet, relayer: info.relayer };
    },

    /** Falcon-signs a plan for the entry's current nonce and hands it to the relayer. */
    async signAndRelay(plan, { owner, signingKey, mode = "send", tamper }) {
      const { entry } = addresses(owner);
      const entryInfo = await connection.getAccountInfo(entry);
      if (!entryInfo) throw new Error("this account isn't registered yet");
      const { nonce } = q.decodeEntry(entryInfo.data);
      const expiresAtSlot = BigInt(await connection.getSlot("confirmed")) + BigInt(EXECUTE_TTL_SLOTS);
      const message = q.executeMessage(entry, nonce, expiresAtSlot, plan.instructions);
      const signature = sign(signingKey, message);
      const instructions = (tamper ? tamper(plan.instructions) : plan.instructions).map(ixToJson);
      return call("/api/relay", {
        entry: entry.toBase58(), signature: Buffer.from(signature).toString("base64"), expiresAtSlot: expiresAtSlot.toString(),
        instructions, unitPrice: plan.unitPrice.toString(), heapBytes: plan.heapBytes, mode,
        requireLegacy: mode === "sign" && plan.sourceVersion === "legacy",
      });
    },
  };
}

/** A short description of each instruction, for the approval screen. */
export function describeInstructions(instructions, smartWallet) {
  const SYSTEM = "11111111111111111111111111111111";
  const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const TOKEN22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
  const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
  const short = (k) => { const s = k.toString(); return s === smartWallet?.toString() ? "your quantum wallet" : `${s.slice(0, 4)}…${s.slice(-4)}`; };
  return instructions.map((ix) => {
    const program = ix.programId.toBase58();
    const d = Buffer.from(ix.data);
    if (program === SYSTEM && d.length === 12 && d.readUInt32LE(0) === 2) {
      return `Send ${(Number(d.readBigUInt64LE(4)) / 1e9).toFixed(9).replace(/\.?0+$/, "")} SOL from ${short(ix.keys[0].pubkey)} to ${short(ix.keys[1].pubkey)}`;
    }
    if (program === MEMO) return `Memo: "${d.toString("utf8").slice(0, 120)}"`;
    if ((program === TOKEN || program === TOKEN22) && d[0] === 12) return `Token transfer: ${d.readBigUInt64LE(1)} base units (decimals ${d[9]}) to ${short(ix.keys[2].pubkey)}`;
    if ((program === TOKEN || program === TOKEN22) && d[0] === 3) return `Token transfer: ${d.readBigUInt64LE(1)} base units to ${short(ix.keys[1].pubkey)}`;
    if (program === ATA) return `Create token account ${short(ix.keys[1].pubkey)} if missing`;
    return `Call program ${short(ix.programId)} with ${ix.keys.length} accounts and ${d.length} bytes of data`;
  });
}

export { TransactionInstruction };
