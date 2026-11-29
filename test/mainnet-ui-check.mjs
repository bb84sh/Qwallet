// Read-only look at the RELEASE build on mainnet: loads extension/dist, puts the mainnet test account
// (keys/mainnet-test-owner.json + mainnet-test-falcon.json, entry #119) into a throwaway profile, sets a
// password, and screenshots the wallet, receive, activity and settings screens. Sends nothing.
import { chromium } from "playwright";
import { readFileSync, rmSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist`;
const shots = `${root}logs/screenshots`;
const profile = "/var/tmp/qwallet-chrome-mainnet-ui";
rmSync(profile, { recursive: true, force: true });
const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${root}keys/mainnet-test-owner.json`, "utf8"))));
const falcon = JSON.parse(readFileSync(`${root}keys/mainnet-test-falcon.json`, "utf8"));
const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 360, height: 600 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`,
    // This server's resolver may still cache the old answer for the relayer's name.
    "--host-resolver-rules=MAP relayerqwallet.bb84.fun 2.29.192.31"] });
try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
  await sw.evaluate((data) => chrome.storage.local.set({ qwallet: data }), { network: "mainnet", origins: [], accounts: { mainnet: {
    owner: [...owner.secretKey], signingKey: falcon.signingKey, verifyingKey: falcon.verifyingKey, receipt: falcon.receipt, chunkIndex: falcon.chunkIndex, source: falcon.source } } });
  const p = await ctx.newPage();
  p.on("console", (m) => console.log("popup console:", m.type(), m.text().slice(0, 200)));
  p.on("pageerror", (e) => console.log("popup error:", e.message.slice(0, 200)));
  await p.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  await p.waitForSelector("#set-password");
  await p.fill("#pw1", "mainnet ui check only"); await p.fill("#pw2", "mainnet ui check only");
  await p.click("#set-password");
  await p.waitForSelector("#smart-wallet", { timeout: 60_000 });
  await p.waitForFunction(() => document.querySelectorAll("#tokens .qw-asset-amount").length > 0, null, { timeout: 60_000 });
  console.log("network control:", (await p.textContent("#net")).trim(), "| network dropdown shown:", (await p.$("#network")) !== null);
  console.log("wallet:", (await p.textContent("#wallet-sol")).trim(), (await p.textContent("#smart-wallet")).trim(), "|", (await p.textContent("#status")).trim());
  await p.screenshot({ path: `${shots}/mainnet-1-wallet.png` });
  await p.click("#go-receive"); await p.waitForSelector("#qr svg");
  await p.screenshot({ path: `${shots}/mainnet-2-receive.png` });
  await p.click("#back"); await p.click("#tab-activity");
  await p.waitForFunction(() => document.querySelectorAll("#activity .qw-tx, #activity .qw-asset-empty").length > 0, null, { timeout: 60_000 });
  console.log("activity rows:", await p.$$eval("#activity .qw-tx", (els) => els.map((e) => e.innerText.replace(/\s+/g, " ").trim())));
  await p.screenshot({ path: `${shots}/mainnet-3-activity.png` });
  await p.click("#tab-settings"); await p.waitForSelector("#offcurve");
  await p.screenshot({ path: `${shots}/mainnet-4-settings.png`, fullPage: true });
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
