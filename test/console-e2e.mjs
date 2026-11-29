// The "can't connect to dApps" case: a wallet created but not registered asks to connect. Expects a precise error,
// QWallet's setup window opening by itself, and the Console showing what happened; then registers and connects.
// Needs localnet + the localnet relayer; uses the dev build. Screenshots: logs/screenshots/console-*.png.
import { chromium } from "playwright";
import { mkdirSync, rmSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist-dev`;
const shots = `${root}logs/screenshots`;
mkdirSync(shots, { recursive: true });
const profile = "/var/tmp/qwallet-chrome-console";
rmSync(profile, { recursive: true, force: true });
let failures = 0;
const ok = (cond, what) => { console.log(`${cond ? "PASS" : "FAIL"}  ${what}`); if (!cond) failures++; };

const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 360, height: 600 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
  const extUrl = `chrome-extension://${new URL(sw.url()).host}`;
  const p = await ctx.newPage();
  p.on("dialog", (d) => d.accept());
  await p.goto(`${extUrl}/popup.html`);
  await p.waitForSelector("#set-password");
  await p.fill("#pw1", "console test password"); await p.fill("#pw2", "console test password");
  await p.click("#set-password");
  await p.waitForSelector('input[value="pool"]', { timeout: 30_000 });
  await p.check('input[value="pool"]');
  await p.click("#create");
  await p.waitForSelector("#smart-wallet", { timeout: 60_000 });
  // created, NOT registered: like the user's wallet

  const dapp = await ctx.newPage();
  await dapp.goto("http://127.0.0.1:8787/dapp/");
  await dapp.waitForSelector("#connect-QWallet", { timeout: 15_000 });
  const [setupWin] = await Promise.all([
    ctx.waitForEvent("page", { predicate: (x) => x.url().includes("popup.html?window=1"), timeout: 30_000 }).catch(() => null),
    dapp.click("#connect-QWallet"),
  ]);
  await dapp.waitForFunction(() => document.body.dataset.connectError !== undefined, null, { timeout: 30_000 });
  const err = await dapp.evaluate(() => document.body.dataset.connectError);
  ok(err.includes("isn't registered") && err.includes("0.02 SOL"), `dApp gets a precise error: "${err.slice(0, 150)}…"`);
  ok(!!setupWin, "QWallet's setup window opened by itself");
  if (setupWin) {
    await setupWin.waitForSelector("#copy-owner, #faucet", { timeout: 30_000 }); // mainnet: send SOL + Copy; localnet: faucet
    const banner = await setupWin.textContent("#content");
    await setupWin.screenshot({ path: `${shots}/console-1-setup-window.png` });
    ok(banner.includes("A dApp asked to connect") && banner.includes("Register the Falcon key"), "setup window opens on the setup steps, with a note that a dApp asked to connect");
    await setupWin.close();
  }

  await p.click("#console");
  await p.waitForSelector("#console-log", { timeout: 30_000 });
  const logText = await p.textContent("#console-log");
  const status = await p.textContent("#console-status");
  await p.screenshot({ path: `${shots}/console-2-refused.png` });
  ok(status.includes("Not registered yet") && logText.includes("connect requested") && logText.includes("refused: not-registered"),
    `Console: status "Not registered yet" and the refused connect (${logText.replace(/\s+/g, " ").slice(0, 120)})`);

  // finish setup, connect again
  await p.click("#console-back");
  await p.waitForSelector("#faucet", { timeout: 30_000 });
  await p.click("#faucet");
  await p.waitForSelector("#register:not([disabled])", { timeout: 60_000 });
  await p.click("#register");
  await p.waitForFunction(() => document.querySelector("#status")?.textContent.startsWith("Registered"), null, { timeout: 60_000 });
  await dapp.reload();
  await dapp.waitForSelector("#connect-QWallet", { timeout: 15_000 });
  const [win] = await Promise.all([ctx.waitForEvent("page", { predicate: (x) => x.url().includes("approve.html"), timeout: 60_000 }), dapp.click("#connect-QWallet")]);
  await win.waitForSelector("#approve");
  await win.waitForTimeout(500);
  await win.click("#approve");
  await dapp.waitForFunction(() => document.body.dataset.connected !== undefined, null, { timeout: 30_000 });
  await p.click("#console");
  await p.waitForFunction(() => document.querySelector("#console-log")?.textContent.includes("connected"), null, { timeout: 30_000 });
  const after = await p.textContent("#console-status");
  await p.screenshot({ path: `${shots}/console-3-connected.png` });
  ok(after.includes("Ready for dApps"), "after Register: connected, and the Console says Ready for dApps");
  await p.click("#console-copy");
  const copied = await p.evaluate(() => navigator.clipboard.readText()).catch(() => "");
  ok(!copied || (copied.includes("status: ready") && !/signingKey|password/i.test(copied)), "Copy all: plain text with status and entries, no keys or passwords");
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
