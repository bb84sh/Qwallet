// Swaps for the quantum wallet through public dApp APIs (mainnet): Jupiter first, then Raydium.
// Each API builds an ordinary transaction for the wallet's address; QWallet wraps it in execute_pq. The wrapped
// transaction carries a 666-byte Falcon signature, so the caller tries route variants until one fits.
import { Buffer } from "buffer";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
const JUP = "https://lite-api.jup.ag/swap/v1";
const RAYDIUM = "https://transaction-v1.raydium.io";

async function getJson(fetchImpl, url, init) {
  const res = await fetchImpl(url, init);
  const text = await res.text();
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}: ${text.slice(0, 160)}`);
  return JSON.parse(text);
}

/** Route variants to try, cheapest-to-wrap last; each yields { source, label, quote summary, bytes }. */
export function swapCandidates({ input, output, amount, slippageBps, wallet, fetchImpl = fetch }) {
  const jupiter = (opts, label) => async () => {
    const qs = new URLSearchParams({ inputMint: input, outputMint: output, amount: String(amount), slippageBps: String(slippageBps) });
    if (opts.maxAccounts) qs.set("maxAccounts", String(opts.maxAccounts));
    if (opts.direct) qs.set("onlyDirectRoutes", "true");
    const quote = await getJson(fetchImpl, `${JUP}/quote?${qs}`);
    const swap = await getJson(fetchImpl, `${JUP}/swap`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ quoteResponse: quote, userPublicKey: wallet, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true }) });
    return { source: "Jupiter", label, route: quote.routePlan.map((r) => r.swapInfo.label).join(" → "),
      outAmount: quote.outAmount, minOut: quote.otherAmountThreshold, priceImpactPct: quote.priceImpactPct, bytes: Buffer.from(swap.swapTransaction, "base64") };
  };
  const raydium = async () => {
    const quote = await getJson(fetchImpl, `${RAYDIUM}/compute/swap-base-in?inputMint=${input}&outputMint=${output}&amount=${amount}&slippageBps=${slippageBps}&txVersion=V0`);
    if (!quote.success) throw new Error(`Raydium: ${quote.msg ?? "no route"}`);
    const tx = await getJson(fetchImpl, `${RAYDIUM}/transaction/swap-base-in`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ computeUnitPriceMicroLamports: "10000", swapResponse: quote, txVersion: "V0", wallet,
        wrapSol: input === SOL_MINT, unwrapSol: output === SOL_MINT }) });
    if (!tx.success || tx.data?.length !== 1) throw new Error("Raydium needs more than one transaction for this swap");
    return { source: "Raydium", label: "Raydium", route: "Raydium", outAmount: quote.data.outputAmount, minOut: quote.data.otherAmountThreshold,
      priceImpactPct: String(quote.data.priceImpactPct ?? ""), bytes: Buffer.from(tx.data[0].transaction, "base64") };
  };
  return [
    jupiter({}, "Jupiter best route"),
    jupiter({ maxAccounts: 20 }, "Jupiter, fewer accounts"),
    jupiter({ maxAccounts: 12, direct: true }, "Jupiter, direct route"),
    raydium,
  ];
}
