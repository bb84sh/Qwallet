// Screenshots of the RELEASE build's screens on mainnet with the test account (read-only; never reveals a key).
// node test/ui-screens.mjs  ->  logs/screenshots/ui-*.png
import { chromium } from "playwright";
import { readFileSync, rmSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist`;
const shots = `${root}logs/screenshots`;
const profile = "/var/tmp/qwallet-chrome-ui";
rmSync(profile, { recursive: true, force: true });
const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${root}keys/mainnet-test-owner.json`, "utf8"))));
const falcon = JSON.parse(readFileSync(`${root}keys/mainnet-test-falcon.json`, "utf8"));
const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 360, height: 600 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
  await sw.evaluate((data) => chrome.storage.local.set({ qwallet: data }), { network: "mainnet", origins: ["https://raydium.io"], accounts: { mainnet: {
    owner: [...owner.secretKey], signingKey: falcon.signingKey, verifyingKey: falcon.verifyingKey, receipt: falcon.receipt, chunkIndex: falcon.chunkIndex, source: falcon.source } } });
  const p = await ctx.newPage();
  await p.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  await p.waitForSelector("#set-password");
  await p.fill("#pw1", "ui screens check"); await p.fill("#pw2", "ui screens check");
  await p.click("#set-password");
  await p.waitForFunction(() => document.querySelectorAll("#tokens .qw-asset-amount").length > 1, null, { timeout: 90_000 });
  const shot = async (name, scrollTo) => {
    if (scrollTo) await p.evaluate((sel) => document.querySelector(sel)?.scrollIntoView({ block: "start" }), scrollTo);
    await p.waitForTimeout(400);
    await p.screenshot({ path: `${shots}/ui-${name}.png` });
  };
  const overflow = async (name) => {
    const r = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth,
      wide: [...document.querySelectorAll("#content *")].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).map((e) => e.className || e.tagName).slice(0, 5) }));
    const wrapped = await p.evaluate(() => [...document.querySelectorAll(".bb84-button")].filter((b) => b.offsetParent && b.scrollHeight > 52).map((b) => b.textContent.trim()));
    console.log(`${name}: page ${r.doc}px of ${r.win}px${r.wide.length ? `, sticking out: ${r.wide.join(", ")}` : ""}${wrapped.length ? `, tall buttons: ${wrapped.join(" | ")}` : ""}`);
  };
  await shot("1-wallet"); await overflow("wallet");
  await shot("2-tokens", "#tokens");
  await p.click("#go-more"); await shot("3-more"); await overflow("more");
  await p.click("#go-console"); await p.waitForSelector("#console-status"); await shot("4-console"); await overflow("console");
  await p.click("#console-back");
  await p.click("#tab-settings"); await p.waitForSelector("#owner-section");
  await shot("5-settings"); await overflow("settings");
  await shot("6-settings-owner", "#owner-section");
  await p.click("#go-export-owner"); await p.waitForSelector("#export-password"); await shot("7-export"); await overflow("export");
  await p.click("#back");
  await p.click("#go-credits"); await p.waitForFunction(() => document.querySelectorAll(".qw-libs li").length > 0, null, { timeout: 30_000 });
  await shot("8-credits"); await overflow("credits");
  await shot("9-credits-libs", ".qw-libs");
  await p.click("#tab-wallet"); await p.click("#go-send"); await p.waitForSelector("#send-review"); await shot("10-send"); await overflow("send");
  await p.click("#back"); await p.click("#go-receive"); await p.waitForSelector("#qr svg"); await shot("11-receive"); await overflow("receive");
  await p.click("#back"); await p.click("#go-swap"); await p.waitForSelector("#swap-review"); await shot("12-swap"); await overflow("swap");
  await p.click("#back"); await p.click("#go-more"); await p.click("#go-stake"); await p.waitForSelector("#stake-review"); await shot("13-stake"); await overflow("stake");
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
