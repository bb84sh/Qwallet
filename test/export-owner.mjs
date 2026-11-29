// Export the owner key from Settings: password asked again, wrong password refused, the exported key is the owner
// key (both formats), hidden on leaving, never logged. Localnet + relayer; dev build. Screenshot: export-owner-*.png.
import { chromium } from "playwright";
import { rmSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist-dev`;
const shots = `${root}logs/screenshots`;
const profile = "/var/tmp/qwallet-chrome-export";
rmSync(profile, { recursive: true, force: true });
const PASSWORD = "export owner test";
let failures = 0;
const ok = (c, w) => { console.log(`${c ? "PASS" : "FAIL"}  ${w}`); if (!c) failures++; };
const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 360, height: 600 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
  const p = await ctx.newPage();
  await p.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  await p.waitForSelector("#set-password");
  await p.fill("#pw1", PASSWORD); await p.fill("#pw2", PASSWORD);
  await p.click("#set-password");
  await p.waitForSelector('input[value="pool"]', { timeout: 30_000 });
  await p.check('input[value="pool"]'); await p.click("#create");
  await p.waitForSelector("#faucet", { timeout: 60_000 }); await p.click("#faucet");
  await p.waitForSelector("#register:not([disabled])", { timeout: 60_000 }); await p.click("#register");
  await p.waitForFunction(() => document.querySelector("#status")?.textContent.startsWith("Registered"), null, { timeout: 60_000 });
  ok(!(await p.textContent("#content")).includes("registering needs"), "after registering, setup step 1 no longer says 'registering needs'");
  const owner = await sw.evaluate(async () => (await chrome.storage.local.get("qwallet")).qwallet.accounts.localnet.ownerAddress);

  await p.click("#tab-settings");
  await p.waitForSelector("#owner-section", { timeout: 30_000 });
  ok((await p.textContent("#settings-owner")).trim() === owner, `Settings shows the owner key ${owner}`);
  await p.click("#go-export-owner");
  await p.fill("#export-password", "not the password");
  await p.click("#show-secret");
  await p.waitForFunction(() => document.querySelector("#error")?.textContent, null, { timeout: 30_000 });
  ok((await p.textContent("#error")).includes("wrong password") && !(await p.$("#owner-secret")), "wrong password: refused, nothing shown");
  await p.fill("#export-password", PASSWORD);
  await p.click("#show-secret");
  await p.waitForSelector("#owner-secret", { timeout: 30_000 });
  await p.screenshot({ path: `${shots}/export-owner-1.png`, fullPage: true });
  const b58 = (await p.textContent("#owner-secret")).trim();
  const json = (await p.textContent("#owner-json")).trim();
  const fromB58 = Keypair.fromSecretKey(bs58.decode(b58)).publicKey.toBase58();
  const fromJson = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(json))).publicKey.toBase58();
  ok(fromB58 === owner && fromJson === owner, "the exported key (base58 and JSON) is the owner key's private key");
  await p.click("#tab-wallet");
  await p.click("#tab-settings");
  await p.click("#go-export-owner");
  ok(!(await p.$("#owner-secret")), "leaving the screen hides the key: it asks for the password again");
  const log = JSON.stringify(await sw.evaluate(async () => (await chrome.storage.local.get("qwalletLog")).qwalletLog ?? []));
  ok(!log.includes(b58) && !log.includes(PASSWORD), "the key and password never reach the Console log");
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
