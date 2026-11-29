// A plain dApp: finds Wallet Standard wallets the way @solana/wallet-adapter does and uses the
// adapter's sendTransaction / signTransaction / signMessage. Nothing qwallet-specific.
import { Buffer } from "buffer";
globalThis.Buffer ??= Buffer;
import { getWallets } from "@wallet-standard/app";
import { StandardWalletAdapter } from "@solana/wallet-standard-wallet-adapter-base";
import { isWalletAdapterCompatibleStandardWallet } from "@solana/wallet-adapter-base";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";

const RPC = "http://127.0.0.1:28899";
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const connection = new Connection(RPC, "confirmed");
const $ = (id) => document.getElementById(id);
const log = (key, value) => { $("log").textContent += `${key}: ${value}\n`; document.body.dataset[key] = value; };
let adapter = null;

function listWallets() {
  const adapters = getWallets().get().filter(isWalletAdapterCompatibleStandardWallet).map((wallet) => new StandardWalletAdapter({ wallet }));
  $("wallets").innerHTML = adapters.length ? "" : "No wallets found.";
  for (const a of adapters) {
    const b = document.createElement("button");
    b.id = `connect-${a.name}`;
    b.innerHTML = `<img src="${a.icon}" width="16" height="16" style="vertical-align:-3px"> Connect ${a.name}`;
    b.onclick = async () => {
      try {
        await a.connect();
        adapter = a;
        $("address").textContent = a.publicKey.toBase58();
        log("connected", a.publicKey.toBase58());
        log("signMessageSupported", String(typeof a.signMessage === "function"));
        for (const id of ["send-sol", "sign-tx", "sign-message", "needs-signer", "send-big"]) $(id).disabled = false;
      } catch (e) { log("connectError", e.message); }
    };
    $("wallets").append(b);
  }
}
getWallets().on("register", listWallets);
listWallets();

$("send-sol").onclick = async () => {
  const to = Keypair.generate().publicKey;
  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: adapter.publicKey, toPubkey: to, lamports: 10_000_000 }),
    new TransactionInstruction({ programId: MEMO, keys: [{ pubkey: adapter.publicKey, isSigner: true, isWritable: false }], data: Buffer.from("gm from the test dApp") }),
  );
  try {
    const sig = await adapter.sendTransaction(tx, connection);
    await connection.confirmTransaction(sig, "confirmed");
    log("sendSignature", sig);
    log("sendRecipientLamports", String(await connection.getBalance(to)));
  } catch (e) { log("sendError", e.message); }
};

$("sign-tx").onclick = async () => {
  const to = Keypair.generate().publicKey;
  const { blockhash } = await connection.getLatestBlockhash();
  const tx = new Transaction({ feePayer: adapter.publicKey, recentBlockhash: blockhash })
    .add(SystemProgram.transfer({ fromPubkey: adapter.publicKey, toPubkey: to, lamports: 3_000_000 }));
  try {
    const signed = await adapter.signTransaction(tx);
    const sig = await connection.sendRawTransaction(signed.serialize());
    await connection.confirmTransaction(sig, "confirmed");
    log("signedSignature", sig);
    log("signedRecipientLamports", String(await connection.getBalance(to)));
  } catch (e) { log("signTxError", e.message); }
};

$("sign-message").onclick = async () => {
  try {
    if (!adapter.signMessage) throw new Error("this wallet does not support signing messages");
    await adapter.signMessage(new TextEncoder().encode("Sign in to the test dApp"));
    log("signMessageResult", "signed");
  } catch (e) { log("signMessageError", e.message); }
};

$("needs-signer").onclick = async () => {
  const mint = Keypair.generate();
  const tx = new Transaction().add(SystemProgram.createAccount({
    fromPubkey: adapter.publicKey, newAccountPubkey: mint.publicKey, lamports: await connection.getMinimumBalanceForRentExemption(82), space: 82, programId: TOKEN,
  }));
  try {
    const sig = await adapter.sendTransaction(tx, connection, { signers: [mint] });
    log("needsSignerSignature", sig);
  } catch (e) { log("needsSignerError", e.message); }
};

$("send-big").onclick = async () => {
  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: adapter.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1_000_000 }),
    new TransactionInstruction({ programId: MEMO, keys: [{ pubkey: adapter.publicKey, isSigner: true, isWritable: false }], data: Buffer.alloc(600, 120) }),
  );
  try { log("bigSignature", await adapter.sendTransaction(tx, connection)); } catch (e) { log("bigError", e.message); }
};
