// Networks qwallet knows. Each names its RPC, the Wallet Standard chain, its relayer and the qpt build
// it uses. Instruction discriminators come from programs.json (Anchor derives them from names, so
// they are the same for every qpt build).
import programs from "./programs.json" with { type: "json" };

const qptBlueshift = { ...programs.qpt, build: "blueshift", keyLen: 1024 };

export const NETWORKS = {
  localnet: {
    label: "Local test validator",
    rpc: "http://127.0.0.1:28899",
    chain: "solana:localnet",
    relayer: "http://127.0.0.1:8787",
    gateway: "http://127.0.0.1:8492", // test/mock-gateway.mjs: settles test USDC, records a Qpu receipt; NOT a QPU
    explorer: (sig) => `https://explorer.solana.com/tx/${sig}?cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A28899`,
    qpt: qptBlueshift,
  },
  mainnet: {
    label: "Solana mainnet (real SOL)",
    // The extension reads through the relayer's proxy: api.mainnet-beta refuses browser-extension origins (403).
    rpc: "https://relayerqwallet.bb84.fun/api/rpc",
    upstreamRpc: "https://api.mainnet-beta.solana.com", // what the relayer and Node scripts call
    chain: "solana:mainnet",
    relayer: "https://relayerqwallet.bb84.fun", // qwallet-relayer.service (deploy/), nginx + Let's Encrypt
    gateway: "https://gateway.bb84.fun", // bb84 Quantum Gateway: real QPUs, paid in USDC with x402
    explorer: (sig) => `https://explorer.solana.com/tx/${sig}`,
    qpt: qptBlueshift, // E4cw…: deployed on mainnet with execute_pq (checked 2026-11-15)
    minUnitPrice: 10_000, // µlamports per CU, so wrapped transactions land; the dApp's price is used if higher
    realFunds: true,
  },
  devnet: {
    label: "Solana devnet",
    rpc: "https://api.devnet.solana.com",
    chain: "solana:devnet",
    relayer: null, // not hosted yet
    explorer: (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`,
    qpt: qptBlueshift,
  },
};

// Everything qpt-core's client() needs for one network.
export const programConfig = (net) => ({ qpt: net.qpt, qproof: programs.qproof, pqMemo: programs.pqMemo });
