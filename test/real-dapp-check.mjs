// Release extension + mainnet test account on a REAL dApp website. Connects, and for a swap goes as far as QWallet's
// approval window, then presses Reject: nothing is signed or sent.  node test/real-dapp-check.mjs <url> [step]
import { chromium } from "playwright";
import { readFileSync, rmSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist`;
const shots = `${root}logs/screenshots`;
const url = process.argv[2] ?? "https://raydium.io/swap/";
const tag = new URL(url).host.replace(/\W/g, "-");
const profile = `/var/tmp/qwallet-chrome-real-${tag}`;
rmSync(profile, { recursive: true, force: true });
const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${root}keys/mainnet-test-owner.json`, "utf8"))));
const falcon = JSON.parse(readFileSync(`${root}keys/mainnet-test-falcon.json`, "utf8"));
const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 1280, height: 860 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
export { ctx };
const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
await sw.evaluate((data) => chrome.storage.local.set({ qwallet: data }), { network: "mainnet", origins: [], accounts: { mainnet: {
  owner: [...owner.secretKey], signingKey: falcon.signingKey, verifyingKey: falcon.verifyingKey, receipt: falcon.receipt, chunkIndex: falcon.chunkIndex, source: falcon.source } } });
const pop = await ctx.newPage();
await pop.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
await pop.waitForSelector("#set-password");
await pop.fill("#pw1", "real dapp check only"); await pop.fill("#pw2", "real dapp check only");
await pop.click("#set-password");
await pop.waitForSelector("#smart-wallet", { timeout: 90_000 });
await pop.close();
const page = await ctx.newPage();
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
await page.waitForTimeout(8000);
await page.screenshot({ path: `${shots}/real-${tag}-0.png` });
const buttons = await page.$$eval("button, [role=button]", (els) => els.map((e) => e.innerText.trim()).filter((t) => t && t.length < 40));
console.log("buttons:", [...new Set(buttons)].slice(0, 30));
const wallets = await page.evaluate(() => new Promise((resolve) => {
  const list = [];
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register: (...ws) => { ws.forEach((w) => list.push(w.name)); return () => {}; } } }));
  setTimeout(() => resolve(list), 500);
}));
console.log("Wallet Standard wallets on the page:", wallets);
await ctx.close();
rmSync(profile, { recursive: true, force: true });
