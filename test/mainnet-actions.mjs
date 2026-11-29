// REAL MAINNET run of QWallet's actions through the RELEASE extension's own buttons, with the funded test account
// (owner F9iv…, quantum wallet HiFG…, entry #119). Tiny amounts; every action is a real Falcon-signed transaction.
// Run only when asked to: node test/mainnet-actions.mjs   (writes logs/mainnet-actions.log, screenshots mainnet-act-*.png)
import { chromium } from "playwright";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist`;
const shots = `${root}logs/screenshots`;
const profile = "/var/tmp/qwallet-chrome-mainnet-actions";
rmSync(profile, { recursive: true, force: true });
const conn = new Connection("https://api.mainnet-beta.solana.com", "confirmed");
const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${root}keys/mainnet-test-owner.json`, "utf8"))));
const falcon = JSON.parse(readFileSync(`${root}keys/mainnet-test-falcon.json`, "utf8"));
const results = [];
const out = (s) => { console.log(s); results.push(s); };

const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 360, height: 600 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--host-resolver-rules=MAP relayerqwallet.bb84.fun 2.29.192.31"] });
try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
  await sw.evaluate((data) => chrome.storage.local.set({ qwallet: data }), { network: "mainnet", origins: [], accounts: { mainnet: {
    owner: [...owner.secretKey], signingKey: falcon.signingKey, verifyingKey: falcon.verifyingKey, receipt: falcon.receipt, chunkIndex: falcon.chunkIndex, source: falcon.source } } });
  const p = await ctx.newPage();
  p.on("dialog", (d) => d.accept());
  await p.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  await p.waitForSelector("#set-password");
  await p.fill("#pw1", "mainnet actions run"); await p.fill("#pw2", "mainnet actions run");
  await p.click("#set-password");
  await p.waitForSelector("#smart-wallet", { timeout: 90_000 });
  const wallet = new PublicKey((await p.textContent("#smart-wallet")).trim());
  out(`quantum wallet ${wallet.toBase58()}, start ${(await conn.getBalance(wallet)) / 1e9} SOL; owner ${(await conn.getBalance(owner.publicKey)) / 1e9} SOL`);

  const home = async () => { await p.click("#tab-wallet"); await p.waitForSelector("#wallet-sol", { timeout: 60_000 }); };
  // Review → Confirm → result; returns the signature, or throws with the popup's error.
  async function confirm(name, shot) {
    await p.waitForFunction(() => document.querySelector("#send-confirm") || document.querySelector("#error")?.textContent, null, { timeout: 180_000 });
    if (!(await p.$("#send-confirm"))) throw new Error(await p.textContent("#error"));
    const review = (await p.textContent("#review")).replace(/\s+/g, " ").trim();
    if (shot) await p.screenshot({ path: `${shots}/mainnet-act-${shot}-review.png`, fullPage: true });
    await p.click("#send-confirm");
    await p.waitForFunction(() => document.querySelector("#send-result") || document.querySelector("#error")?.textContent, null, { timeout: 180_000 });
    if (!(await p.$("#send-result"))) throw new Error(await p.textContent("#error"));
    const sig = await p.getAttribute("#send-result", "data-signature");
    const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
    const falconLog = tx?.meta?.logMessages?.find((l) => l.includes("(Falcon)")) ?? "";
    out(`✅ ${name}: ${tx?.meta?.computeUnitsConsumed ?? "?"} CU, ${falconLog.replace("Program log: ", "")}\n   https://explorer.solana.com/tx/${sig}`);
    await p.click("#send-done");
    await p.waitForSelector("#wallet-sol", { timeout: 60_000 });
    return { sig, review };
  }
  async function step(name, fn) {
    try { return await fn(); } catch (e) { out(`❌ ${name}: ${String(e.message).slice(0, 300)}`); await home().catch(() => {}); return null; }
  }

  // 0. Add SOL: owner key → quantum wallet (owner-signed, not Falcon)
  await step("Add SOL", async () => {
    const before = await conn.getBalance(wallet);
    await p.click("#go-more"); await p.click("#go-add");
    await p.fill("#amount", "0.04"); await p.click("#fund");
    await p.waitForSelector("#wallet-sol", { timeout: 90_000 });
    const after = await conn.getBalance(wallet);
    out(`✅ Add SOL from the owner key: +${(after - before) / 1e9} SOL (owner-signed)`);
  });

  // 1. Send SOL back to the owner key
  await step("Send SOL", async () => {
    await p.click("#go-send");
    await p.waitForSelector('#send-asset option[value="SOL"]:not([data-loading])', { state: "attached", timeout: 60_000 });
    await p.fill("#send-to", owner.publicKey.toBase58()); await p.fill("#send-amount", "0.001");
    await p.click("#send-review");
    await confirm("Send 0.001 SOL", "1-send");
  });

  // 2. Swap 0.001 SOL → USDC
  await step("Swap", async () => {
    await p.click("#go-swap");
    await p.waitForSelector('#swap-from option[value="SOL"]:not([data-loading])', { state: "attached", timeout: 60_000 });
    await p.fill("#swap-amount", "0.001");
    await p.click("#swap-review");
    const r = await confirm("Swap 0.001 SOL → USDC", "2-swap");
    out(`   ${r.review.match(/Route[^M]*/)?.[0] ?? ""}`);
  });

  // 3. Create a token, mint more, burn, send some
  let mint = null;
  await step("Create token", async () => {
    await p.click("#go-more"); await p.click("#go-create-token");
    await p.fill("#token-symbol", "QBIT"); await p.fill("#token-decimals", "6"); await p.fill("#token-supply", "1000");
    await p.click("#token-review");
    const r = await confirm("Create token QBIT (1,000)", "3-create-token");
    mint = r.review.match(/Mint address\s*([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1];
    out(`   mint ${mint}: https://explorer.solana.com/address/${mint}`);
  });
  const openToken = async () => {
    await p.click("#refresh");
    await p.waitForSelector(`[data-token="${mint}"]`, { timeout: 90_000 });
    await p.click(`[data-token="${mint}"]`);
    await p.waitForSelector("#token-amount", { timeout: 60_000 });
  };
  if (mint) {
    await step("Mint more", async () => { await openToken(); await p.fill("#token-amount", "500"); await p.click("#token-mint"); await confirm("Mint 500 more QBIT", "4-mint"); });
    await step("Burn", async () => { await openToken(); await p.fill("#token-amount", "100"); await p.click("#token-burn"); await confirm("Burn 100 QBIT", "5-burn"); });
    await step("Send token", async () => {
      await openToken(); await p.click("#token-send");
      await p.waitForSelector('#send-asset option[value="SOL"]:not([data-loading])', { state: "attached", timeout: 60_000 });
      await p.fill("#send-to", owner.publicKey.toBase58()); await p.fill("#send-amount", "10");
      await p.click("#send-review");
      await confirm("Send 10 QBIT to the owner key", "6-send-token");
    });
  }

  // 5. Stake 0.01 SOL with the top validator, then unstake
  let staked = false;
  await step("Stake", async () => {
    await p.click("#go-more"); await p.click("#go-stake");
    await p.waitForSelector("#stake-review:not([disabled])", { timeout: 120_000 });
    await p.fill("#stake-amount", "0.01");
    await p.click("#stake-review");
    const r = await confirm("Stake 0.01 SOL", "8-stake");
    out(`   ${r.review.match(/Validator\s*[1-9A-HJ-NP-Za-km-z]{32,44}/)?.[0] ?? ""}`);
    staked = true;
  });
  if (staked) {
    await step("Unstake", async () => {
      await p.click("#go-more"); await p.click("#go-stake");
      await p.waitForSelector("[data-unstake]", { timeout: 120_000 });
      await p.click("[data-unstake]");
      await confirm("Unstake (deactivate)", "9-unstake");
    });
  }

  // Activity
  await p.click("#tab-activity");
  await p.waitForFunction(() => document.querySelectorAll("#activity .qw-tx").length > 0, null, { timeout: 90_000 }).catch(() => {});
  await p.screenshot({ path: `${shots}/mainnet-act-10-activity.png` });
  out(`end: quantum wallet ${(await conn.getBalance(wallet)) / 1e9} SOL; owner ${(await conn.getBalance(owner.publicKey)) / 1e9} SOL`);
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
  writeFileSync(`${root}logs/mainnet-actions.log`, results.join("\n") + "\n");
}
