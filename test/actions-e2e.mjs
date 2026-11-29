// Wallet actions end to end in the extension (dev build) on the private test validator: create a token, mint more,
// burn, send it, clean up an empty token account, stake and unstake, swap notice, encrypted backup + restore.
// Needs localnet + setup-local + the localnet relayer. Screenshots: logs/screenshots/act-*.png.
import { chromium } from "playwright";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { NETWORKS } from "../lib/networks.js";
import { TOKEN, ata, createAtaIdempotent } from "../lib/tokens.js";

const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist-dev`;
const shots = `${root}logs/screenshots`;
mkdirSync(shots, { recursive: true });
const conn = new Connection(NETWORKS.localnet.rpc, "confirmed");
const PASSWORD = "actions test password";
let failures = 0;
const ok = (cond, what) => { console.log(`${cond ? "PASS" : "FAIL"}  ${what}`); if (!cond) failures++; };
const launch = (dir) => { rmSync(dir, { recursive: true, force: true }); return chromium.launchPersistentContext(dir, { channel: "chromium", headless: true, viewport: { width: 360, height: 600 }, acceptDownloads: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] }); };
const openPopup = async (ctx) => { const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker"); const p = await ctx.newPage(); p.on("dialog", (d) => d.accept()); await p.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`); return p; };

const ctx = await launch("/var/tmp/qwallet-chrome-actions");
let backupPath, walletAddress;
try {
  const p = await openPopup(ctx);
  await p.waitForSelector("#set-password");
  await p.fill("#pw1", PASSWORD); await p.fill("#pw2", PASSWORD);
  await p.click("#set-password");
  await p.waitForSelector('input[value="pool"]', { timeout: 30_000 });
  await p.check('input[value="pool"]');
  await p.click("#create");
  await p.waitForSelector("#faucet", { timeout: 60_000 });
  await p.click("#faucet");
  await p.waitForSelector("#register:not([disabled])", { timeout: 60_000 });
  await p.click("#register");
  await p.waitForFunction(() => document.querySelector("#status")?.textContent.startsWith("Registered"), null, { timeout: 60_000 });
  await p.click("#setup-add"); await p.waitForSelector("#fund"); await p.fill("#amount", "1.8"); await p.click("#fund");
  await p.waitForFunction(() => document.querySelector("#wallet-sol")?.textContent === "1.8 SOL", null, { timeout: 60_000 });
  await p.click("#qday");
  await p.waitForFunction(() => document.querySelector("#status")?.textContent.startsWith("Q-Day on"), null, { timeout: 60_000 });
  walletAddress = (await p.textContent("#smart-wallet")).trim();
  const wallet = new PublicKey(walletAddress);
  await p.screenshot({ path: `${shots}/act-1-wallet.png` });
  ok(true, `wallet ready, Q-Day on: ${walletAddress}`);

  const confirmOp = async (shot) => {
    await p.waitForSelector("#send-confirm", { timeout: 90_000 }).catch(async (e) => { throw new Error(`no review: ${await p.textContent("#error")}`); });
    const text = await p.textContent("#review");
    if (shot) await p.screenshot({ path: `${shots}/${shot}.png` });
    await p.click("#send-confirm");
    await p.waitForSelector("#send-result", { timeout: 120_000 });
    const sig = await p.getAttribute("#send-result", "data-signature");
    await p.click("#send-done");
    await p.waitForSelector("#wallet-sol", { timeout: 30_000 });
    return { text, sig };
  };
  const tokenAmount = async (mint, owner = wallet) => (await conn.getTokenAccountBalance(ata(owner, mint)).catch(() => null))?.value.amount ?? null;

  // ---- create a token ----
  await p.click("#go-more");
  await p.screenshot({ path: `${shots}/act-2-more.png` });
  await p.click("#go-create-token");
  await p.fill("#token-symbol", "QBIT"); await p.fill("#token-decimals", "6"); await p.fill("#token-supply", "1000");
  await p.click("#token-review");
  const created = await confirmOp("act-3-create-token-review");
  const mintAddr = created.text.match(/Mint address([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1];
  const mint = new PublicKey(mintAddr);
  const mintInfo = (await conn.getParsedAccountInfo(mint)).value.data.parsed.info;
  ok(mintInfo.mintAuthority === walletAddress && mintInfo.freezeAuthority === null && (await tokenAmount(mint)) === "1000000000",
    `created token ${mintAddr}: mint authority = the quantum wallet, no freeze authority, 1,000 minted to it`);
  await p.click("#refresh");
  await p.waitForFunction(() => document.querySelector("#tokens")?.textContent.includes("QBIT"), null, { timeout: 60_000 });
  ok((await p.textContent("#tokens")).includes("yours"), "token list shows QBIT with a 'yours' tag");

  // ---- mint more, burn ----
  await p.click(`[data-token="${mintAddr}"]`);
  await p.waitForSelector("#token-mint", { timeout: 30_000 });
  await p.fill("#token-amount", "500"); await p.click("#token-mint");
  await confirmOp();
  ok((await tokenAmount(mint)) === "1500000000", "minted 500 more with the Falcon key (1,500)");
  await p.click("#refresh");
  await p.waitForSelector(`[data-token="${mintAddr}"]`, { timeout: 60_000 });
  await p.click(`[data-token="${mintAddr}"]`);
  await p.waitForSelector("#token-burn", { timeout: 30_000 });
  await p.screenshot({ path: `${shots}/act-4-token.png` });
  await p.fill("#token-amount", "100"); await p.click("#token-burn");
  await confirmOp();
  ok((await tokenAmount(mint)) === "1400000000" && (await conn.getParsedAccountInfo(mint)).value.data.parsed.info.supply === "1400000000", "burned 100 (balance and supply 1,400)");

  // ---- send the token ----
  const friend = Keypair.generate().publicKey;
  await p.click("#refresh");
  await p.waitForSelector(`[data-token="${mintAddr}"]`, { timeout: 60_000 });
  await p.click(`[data-token="${mintAddr}"]`);
  await p.waitForSelector("#token-send"); await p.click("#token-send");
  await p.waitForSelector('#send-asset option[value="SOL"]:not([data-loading])', { state: "attached", timeout: 30_000 });
  await p.fill("#send-to", friend.toBase58()); await p.fill("#send-amount", "400");
  await p.click("#send-review");
  const sentTok = await confirmOp();
  ok((await tokenAmount(mint, friend)) === "400000000" && sentTok.text.includes("New token account"), "sent 400 QBIT; the review showed the recipient's new token account");

  // ---- Clean up was removed (2026-11-29) ----
  await p.click("#go-more");
  ok(!(await p.$("#go-cleanup")) && !(await p.textContent("#content")).includes("Clean up"), "More screen has no Clean up option");
  await p.click("#back");

  // ---- stake, unstake ----
  await p.click("#go-more"); await p.click("#go-stake");
  await p.waitForSelector("#stake-review:not([disabled])", { timeout: 60_000 });
  await p.fill("#stake-amount", "1");
  await p.click("#stake-review");
  const staked = await confirmOp("act-6-stake-review");
  const stakeAddr = staked.text.match(/Stake account([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1];
  const stakeInfo = (await conn.getParsedAccountInfo(new PublicKey(stakeAddr))).value.data.parsed.info;
  ok(stakeInfo.meta.authorized.staker === walletAddress && stakeInfo.meta.authorized.withdrawer === walletAddress && !!stakeInfo.stake?.delegation,
    `staked 1 SOL in ${stakeAddr}: delegated, staker and withdrawer = the quantum wallet`);
  await p.click("#go-more"); await p.click("#go-stake");
  await p.waitForSelector("[data-unstake]", { timeout: 60_000 });
  await p.screenshot({ path: `${shots}/act-7-stake.png` });
  await p.click("[data-unstake]");
  await confirmOp();
  const deact = (await conn.getParsedAccountInfo(new PublicKey(stakeAddr))).value.data.parsed.info.stake.delegation.deactivationEpoch;
  ok(deact !== "18446744073709551615", `unstaked: deactivation epoch ${deact}`);

  // ---- swap is mainnet-only ----
  await p.click("#go-swap");
  ok((await p.textContent("#content")).includes("Swaps are on mainnet"), "Swap on the local validator says swaps use mainnet liquidity");
  await p.click("#back");

  // ---- backup ----
  await p.click("#tab-settings");
  await p.waitForSelector("#backup");
  const [download] = await Promise.all([p.waitForEvent("download"), p.click("#backup")]);
  backupPath = "/var/tmp/qwallet-backup-test.json";
  await download.saveAs(backupPath);
  const b = JSON.parse(readFileSync(backupPath, "utf8"));
  ok(b.format === "qwallet-backup-v1" && b.accounts.localnet.sealed && !JSON.stringify(b).includes('"signingKey"') && b.labels[mintAddr] === "QBIT", "backup file: encrypted accounts, no plain keys, token label kept");
} finally {
  await ctx.close();
}

// ---- restore into a fresh browser profile ----
const ctx2 = await launch("/var/tmp/qwallet-chrome-restore");
try {
  const p = await openPopup(ctx2);
  await p.waitForSelector("#set-password");
  await p.click("summary:has-text('Restore')");
  await p.setInputFiles("#restore-file", backupPath);
  await p.fill("#restore-password", "wrong password!!");
  await p.click("#restore");
  await p.waitForFunction(() => document.querySelector("#error")?.textContent.length > 0, null, { timeout: 30_000 });
  const wrong = await p.textContent("#error");
  await p.fill("#restore-password", PASSWORD);
  await p.click("#restore");
  await p.waitForSelector("#smart-wallet", { timeout: 60_000 });
  const restored = (await p.textContent("#smart-wallet")).trim();
  await p.screenshot({ path: `${shots}/act-8-restored.png` });
  ok(wrong.includes("wrong password") && restored === walletAddress, `restored in a new browser: wrong password refused, same quantum wallet ${restored}`);
  // the restored keys sign
  const to = Keypair.generate().publicKey;
  await p.click("#go-send");
  await p.waitForSelector('#send-asset option[value="SOL"]:not([data-loading])', { state: "attached", timeout: 30_000 });
  await p.fill("#send-to", to.toBase58()); await p.fill("#send-amount", "0.01");
  await p.click("#send-review"); await p.waitForSelector("#send-confirm", { timeout: 60_000 }); await p.click("#send-confirm");
  await p.waitForSelector("#send-result", { timeout: 120_000 });
  ok((await conn.getBalance(to)) === 10_000_000, "the restored Falcon key signs: 0.01 SOL sent");
} finally {
  await ctx2.close();
  rmSync("/var/tmp/qwallet-chrome-actions", { recursive: true, force: true });
  rmSync("/var/tmp/qwallet-chrome-restore", { recursive: true, force: true });
  if (backupPath) rmSync(backupPath, { force: true });
}
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
