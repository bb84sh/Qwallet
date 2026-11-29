// The stuck-at-Register case: the owner key holds exactly 0.01 SOL. Register must be enabled and must succeed
// (rent for the entry is about 0.0087 SOL). Localnet + relayer; dev build.
import { chromium } from "playwright";
import { rmSync } from "node:fs";
import { Connection, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist-dev`;
const profile = "/var/tmp/qwallet-chrome-regmin";
rmSync(profile, { recursive: true, force: true });
const conn = new Connection("http://127.0.0.1:28899", "confirmed");
let failures = 0;
const ok = (c, w) => { console.log(`${c ? "PASS" : "FAIL"}  ${w}`); if (!c) failures++; };
const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 360, height: 600 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
  const p = await ctx.newPage();
  await p.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  await p.waitForSelector("#set-password");
  await p.fill("#pw1", "register min test"); await p.fill("#pw2", "register min test");
  await p.click("#set-password");
  await p.waitForSelector('input[value="pool"]', { timeout: 30_000 });
  await p.check('input[value="pool"]'); await p.click("#create");
  await p.waitForSelector("#register", { timeout: 60_000 });
  ok(await p.isDisabled("#register"), "with 0 SOL on the owner key, Register is disabled");
  const owner = await sw.evaluate(async () => (await chrome.storage.local.get("qwallet")).qwallet.accounts.localnet.ownerAddress);
  await conn.confirmTransaction(await conn.requestAirdrop(new PublicKey(owner), 0.01 * LAMPORTS_PER_SOL), "confirmed");
  await p.reload();
  await p.waitForSelector("#register", { timeout: 60_000 });
  const note = await p.textContent(".qw-steps");
  ok(!(await p.isDisabled("#register")), `with exactly 0.01 SOL, Register is enabled (${note.match(/registering needs [\d.]+/)?.[0]})`);
  await p.click("#register");
  await p.waitForFunction(() => document.querySelector("#status")?.textContent.startsWith("Registered"), null, { timeout: 60_000 });
  ok(true, `registered with 0.01 SOL; owner key left with ${(await conn.getBalance(new PublicKey(owner))) / 1e9} SOL`);
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
