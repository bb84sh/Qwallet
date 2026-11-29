// Read-only look at the RELEASE build's QPU choice on mainnet (gateway.bb84.fun). Creates a throwaway owner key
// in a temporary profile and shows the funding screen. Pays NOTHING (the new owner key holds no USDC).
import { chromium } from "playwright";
import { rmSync } from "node:fs";
const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist`;
const shots = `${root}logs/screenshots`;
const profile = "/var/tmp/qwallet-chrome-mainnet-qpu";
rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 360, height: 600 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--host-resolver-rules=MAP relayerqwallet.bb84.fun 2.29.192.31"] });
try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
  const p = await ctx.newPage();
  p.on("dialog", (d) => d.dismiss());
  await p.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  await p.waitForSelector("#set-password");
  await p.fill("#pw1", "mainnet qpu ui check"); await p.fill("#pw2", "mainnet qpu ui check");
  await p.click("#set-password");
  await p.waitForFunction(() => document.querySelectorAll('#sources input[value^="qpu:"]').length > 0 || document.querySelector("#error")?.textContent, null, { timeout: 60_000 });
  console.log("options:", await p.$$eval("#sources .qw-source", (els) => els.map((e) => e.innerText.replace(/\s+/g, " ").trim())));
  console.log("error:", await p.textContent("#error"));
  await p.screenshot({ path: `${shots}/mainnet-qpu-1-choose.png` });
  const online = await p.$('#sources input[value^="qpu:"]:not([disabled])');
  if (online) {
    await online.check();
    await p.click("#create");
    await p.waitForSelector("#owner-address", { timeout: 60_000 });
    console.log("run button disabled (no USDC):", await p.isDisabled("#qpu-run"), "|", (await p.textContent(".qw-steps")).replace(/\s+/g, " ").slice(0, 160));
    await p.screenshot({ path: `${shots}/mainnet-qpu-2-fund.png` });
  }
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
