// RELEASE build on mainnet with the test account: Swap 0.001 SOL → USDC up to the review screen (route found and
// sized). Never presses Confirm, so nothing is signed or sent. Also opens Stake to list mainnet validators.
import { chromium } from "playwright";
import { readFileSync, rmSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist`;
const shots = `${root}logs/screenshots`;
const profile = "/var/tmp/qwallet-chrome-mainnet-swap";
rmSync(profile, { recursive: true, force: true });
const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${root}keys/mainnet-test-owner.json`, "utf8"))));
const falcon = JSON.parse(readFileSync(`${root}keys/mainnet-test-falcon.json`, "utf8"));
const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 360, height: 600 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--host-resolver-rules=MAP relayerqwallet.bb84.fun 2.29.192.31"] });
try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
  await sw.evaluate((data) => chrome.storage.local.set({ qwallet: data }), { network: "mainnet", origins: [], accounts: { mainnet: {
    owner: [...owner.secretKey], signingKey: falcon.signingKey, verifyingKey: falcon.verifyingKey, receipt: falcon.receipt, chunkIndex: falcon.chunkIndex, source: falcon.source } } });
  const p = await ctx.newPage();
  await p.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  await p.waitForSelector("#set-password");
  await p.fill("#pw1", "mainnet swap ui check"); await p.fill("#pw2", "mainnet swap ui check");
  await p.click("#set-password");
  await p.waitForSelector("#go-swap:not([disabled])", { timeout: 60_000 });
  await p.screenshot({ path: `${shots}/mainnet-5-wallet-actions.png` });
  await p.click("#go-swap");
  await p.waitForSelector('#swap-from option[value="SOL"]:not([data-loading])', { state: "attached", timeout: 60_000 });
  await p.fill("#swap-amount", "0.001");
  await p.click("#swap-review");
  await p.waitForFunction(() => document.querySelector("#send-confirm") || document.querySelector("#error")?.textContent, null, { timeout: 120_000 });
  const reviewed = await p.$("#review");
  console.log(reviewed ? `swap review: ${(await p.textContent("#review")).replace(/\s+/g, " ").slice(0, 300)}` : `swap error: ${await p.textContent("#error")}`);
  await p.screenshot({ path: `${shots}/mainnet-6-swap-review.png`, fullPage: true });
  // Stake screen: mainnet validators via the proxy (no stake is made)
  await p.click("#tab-wallet"); await p.click("#go-more"); await p.click("#go-stake");
  await p.waitForSelector("#stake-review:not([disabled])", { timeout: 90_000 }).catch(() => {});
  console.log("validators listed:", await p.$$eval("#stake-vote option", (o) => o.length), "| first:", await p.$eval("#stake-vote option", (o) => o.textContent).catch(() => "-"));
  await p.screenshot({ path: `${shots}/mainnet-7-stake.png` });
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
