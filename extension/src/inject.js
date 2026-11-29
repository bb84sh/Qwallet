// Runs in the dApp page (MAIN world). Registers QWallet by BB84 as a Wallet Standard wallet, so dApps that use
// @solana/wallet-adapter (or the Wallet Standard directly) list it. Every call goes to the extension
// through content.js; the extension asks the user before connecting or signing.
import { registerWallet } from "@wallet-standard/wallet";
import bs58 from "bs58";
import { ICON } from "./icon.js";

const CHAINS = ["solana:mainnet", "solana:devnet", "solana:localnet"];
const FEATURES = ["solana:signAndSendTransaction", "solana:signTransaction"];
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

let nextId = 1;
const pending = new Map();
window.addEventListener("message", (e) => {
  if (e.source !== window || e.data?.source !== "qwallet-content") return;
  const p = pending.get(e.data.id);
  if (!p) return;
  pending.delete(e.data.id);
  if (e.data.error) p.reject(Object.assign(new Error(e.data.error.message), { code: e.data.error.code }));
  else p.resolve(e.data.result);
});
const call = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject });
  window.postMessage({ source: "qwallet-page", id, method, params }, "*");
});

let accounts = [];
const listeners = new Set();
function setAccounts(list) {
  accounts = list.map((a) => Object.freeze({
    address: a.address, publicKey: bs58.decode(a.address), chains: CHAINS, features: FEATURES, label: "QWallet (Falcon-512)", icon: ICON,
  }));
  for (const l of listeners) l({ accounts: accounts.slice() });
}

const wallet = {
  version: "1.0.0",
  name: "QWallet",
  icon: ICON,
  chains: CHAINS,
  get accounts() { return accounts.slice(); },
  features: {
    "standard:connect": { version: "1.0.0", async connect({ silent } = {}) {
      const r = await call("connect", { silent: !!silent });
      setAccounts(r.accounts);
      return { accounts: accounts.slice() };
    } },
    "standard:disconnect": { version: "1.0.0", async disconnect() { await call("disconnect"); setAccounts([]); } },
    "standard:events": { version: "1.0.0", on(event, listener) {
      if (event !== "change") return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    } },
    "solana:signAndSendTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], async signAndSendTransaction(...inputs) {
      const out = [];
      for (const input of inputs) {
        const r = await call("signAndSendTransaction", { transaction: b64(input.transaction), chain: input.chain });
        out.push({ signature: bs58.decode(r.signature) });
      }
      return out;
    } },
    "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], async signTransaction(...inputs) {
      const out = [];
      for (const input of inputs) {
        const r = await call("signTransaction", { transaction: b64(input.transaction), chain: input.chain });
        out.push({ signedTransaction: unb64(r.transaction) });
      }
      return out;
    } },
    // No solana:signMessage: a smart account has no Ed25519 key to sign messages with.
  },
};

registerWallet(wallet);
