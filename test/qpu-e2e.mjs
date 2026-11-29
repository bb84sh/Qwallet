// QPU-seeded wallet creation, end to end on the private test validator, with test/mock-gateway.mjs standing in
// for gateway.bb84.fun (NOT a QPU: random counts). Needs localnet + setup-local + the localnet relayer running,
// and `node scripts/build-extension.mjs --dev`. Screenshots: logs/screenshots/qpu-*.png.
import { chromium } from "playwright";
import { mkdirSync, rmSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { startMockGateway } from "./mock-gateway.mjs";
import { seedFromJob } from "../lib/qpu.js";
import { client } from "../lib/qpt-core.js";
import { NETWORKS, programConfig } from "../lib/networks.js";
import { ata } from "../lib/tokens.js";

const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist-dev`;
const shots = `${root}logs/screenshots`;
mkdirSync(shots, { recursive: true });
const profile = "/var/tmp/qwallet-chrome-qpu";
rmSync(profile, { recursive: true, force: true });
const conn = new Connection(NETWORKS.localnet.rpc, "confirmed");
const q = client(programConfig(NETWORKS.localnet));
let failures = 0;
const ok = (cond, what) => { console.log(`${cond ? "PASS" : "FAIL"}  ${what}`); if (!cond) failures++; };

const mock = await startMockGateway();
const context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 360, height: 600 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
try {
  const sw = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
  const popup = await context.newPage();
  popup.on("dialog", (d) => d.accept());
  await popup.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  await popup.waitForSelector("#set-password");
  await popup.fill("#pw1", "qpu test password"); await popup.fill("#pw2", "qpu test password");
  await popup.click("#set-password");

  // ---- choose the QPU ----
  await popup.waitForSelector('input[value="qpu:mock:test-qpu"]', { timeout: 30_000 });
  const chosen = await popup.isChecked('input[value="qpu:mock:test-qpu"]');
  const sourcesText = await popup.textContent("#sources");
  await popup.screenshot({ path: `${shots}/qpu-1-choose.png` });
  ok(chosen && sourcesText.includes("Test QPU") && sourcesText.includes("QWallet seed pool"), `create: QPU backends from the gateway (first online one preselected) and the free pool`);
  await popup.click("#create");
  await popup.waitForSelector("#owner-address", { timeout: 30_000 });
  const owner = (await popup.textContent("#owner-address")).trim();
  ok(await popup.isDisabled("#qpu-run"), "Run is disabled until the owner key holds the price");

  // ---- fund the owner key: test USDC for the gateway, SOL for registering later ----
  await mock.fund(owner, 2_000_000n);
  await conn.confirmTransaction(await conn.requestAirdrop(new PublicKey(owner), LAMPORTS_PER_SOL), "confirmed");
  await popup.click("#qpu-refresh");
  await popup.waitForSelector("#qpu-run:not([disabled])", { timeout: 30_000 });
  await popup.screenshot({ path: `${shots}/qpu-2-fund.png` });
  const treasuryBefore = Number((await conn.getTokenAccountBalance(ata(mock.treasury, mock.mint))).value.amount);

  // ---- pay and run ----
  await popup.click("#qpu-run");
  await popup.waitForSelector("#qpu-status", { timeout: 60_000 });
  await popup.screenshot({ path: `${shots}/qpu-3-running.png` });
  await popup.waitForSelector("#smart-wallet", { timeout: 90_000 });
  const treasuryAfter = Number((await conn.getTokenAccountBalance(ata(mock.treasury, mock.mint))).value.amount);
  ok(treasuryAfter - treasuryBefore === Number(mock.price), `x402 payment settled on-chain: treasury +${treasuryAfter - treasuryBefore} (price ${mock.price}), signed by the owner key, fee paid by the facilitator`);
  const job = [...mock.jobs.values()][0];
  ok(job?.status === "completed", `the job finished: ${Object.keys(job.result.counts.counts).length} distinct outcomes in ${job.shots} shots`);

  // ---- register with the job's receipt, then use the key ----
  await popup.click("#register");
  await popup.waitForFunction(() => document.querySelector("#status")?.textContent.startsWith("Registered"), null, { timeout: 60_000 });
  const entry = q.entry(new PublicKey(owner));
  const entryData = (await conn.getAccountInfo(entry)).data;
  const entryReceipt = new PublicKey(entryData.subarray(8 + 32 + 8 + 1024, 8 + 32 + 8 + 1024 + 32)).toBase58();
  ok(entryReceipt === job.result.receipt.onchain.receipt, `registered on-chain with the QPU job's qproof receipt ${entryReceipt}`);
  await popup.click("#setup-add");
  await popup.waitForSelector("#fund");
  await popup.fill("#amount", "0.3");
  await popup.click("#fund");
  await popup.waitForFunction(() => document.querySelector("#wallet-sol")?.textContent === "0.3 SOL", null, { timeout: 60_000 });
  await popup.click("#qday");
  await popup.waitForFunction(() => document.querySelector("#status")?.textContent.startsWith("Q-Day on"), null, { timeout: 60_000 });
  await popup.screenshot({ path: `${shots}/qpu-4-wallet.png` });

  const to = Keypair.generate().publicKey;
  await popup.click("#go-send");
  await popup.waitForSelector('#send-asset option[value="SOL"]:not([data-loading])', { state: "attached", timeout: 30_000 });
  await popup.fill("#send-to", to.toBase58());
  await popup.fill("#send-amount", "0.01");
  await popup.click("#send-review");
  await popup.waitForSelector("#send-confirm", { timeout: 60_000 });
  await popup.click("#send-confirm");
  await popup.waitForSelector("#send-result", { timeout: 120_000 });
  ok((await conn.getBalance(to)) === 10_000_000, "the QPU-seeded Falcon key signs: 0.01 SOL sent from the popup after Q-Day");
  await popup.click("#send-done");
  await popup.click("#tab-settings");
  await popup.waitForSelector("#offcurve");
  const settings = await popup.textContent("#content");
  await popup.screenshot({ path: `${shots}/qpu-5-settings.png`, fullPage: true });
  ok(settings.includes("(real QPU), job " + job.id), `Settings shows the key's source: ${settings.match(/Mock[^·]*job j_\w+/)?.[0] ?? "?"}`);

  // ---- what the wallet must refuse ----
  const qproof = q.QPROOF;
  const receiptAccount = await conn.getAccountInfo(new PublicKey(job.result.receipt.onchain.receipt));
  const tampered = structuredClone(job);
  const firstKey = Object.keys(tampered.result.counts.counts)[0];
  tampered.result.counts.counts[firstKey] += 1;
  let msg = "";
  try { seedFromJob(tampered, { backend: job.backend, receiptAccount, qproof, own32: new Uint8Array(32) }); } catch (e) { msg = e.message; }
  ok(msg.includes("don't match"), `tampered counts are refused: "${msg}"`);
  const poolReceipt = (await (await fetch(`${NETWORKS.localnet.relayer}/api/info`)).json()).receipt; // a LocalSimulator receipt
  const simReceipt = structuredClone(job);
  simReceipt.result.receipt.onchain.receipt = poolReceipt;
  msg = "";
  try { seedFromJob(simReceipt, { backend: job.backend, receiptAccount: await conn.getAccountInfo(new PublicKey(poolReceipt)), qproof, own32: new Uint8Array(32) }); } catch (e) { msg = e.message; }
  ok(msg.includes("LocalSimulator"), `a receipt that isn't from a QPU is refused: "${msg}"`);
} finally {
  await context.close();
  mock.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
