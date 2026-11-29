// Browser end-to-end test: the real extension in Chromium (Playwright), the test dApp, the relayer and
// the private test validator. Needs: scripts/localnet.sh + setup-local.mjs, relayer/server.mjs running,
// and `node scripts/build-extension.mjs --dev && node scripts/build-dapp.mjs` (the dev build has the local validator).
// Screenshots go to logs/screenshots/.
import { chromium } from "playwright";
import { mkdirSync, rmSync } from "node:fs";
import { readFileSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { TOKEN, ata, createAtaIdempotent } from "../lib/tokens.js";
import { loadFalcon } from "../lib/falcon.js";
import { NETWORKS } from "../lib/networks.js";
import { walletCore } from "../lib/wallet.js";

const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension/dist-dev`;
const shots = `${root}logs/screenshots`;
mkdirSync(shots, { recursive: true });
const profile = "/var/tmp/qwallet-chrome-profile";
rmSync(profile, { recursive: true, force: true });
const conn = new Connection("http://127.0.0.1:28899", "confirmed");

let failures = 0;
const ok = (cond, what) => { console.log(`${cond ? "PASS" : "FAIL"}  ${what}`); if (!cond) failures++; };

const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium", headless: true, viewport: { width: 360, height: 600 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
try {
  const sw = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
  const extId = new URL(sw.url()).host;
  console.log(`extension loaded: ${extId}`);

  // ---- an account stored the old way (keys in clear), then the password encrypts it ----
  await loadFalcon(async () => readFileSync(`${root}wasm/falcon512.wasm`));
  const core = walletCore({ net: NETWORKS.localnet, connection: conn });
  const k = await core.newFalconKey();
  const legacyOwner = Keypair.generate();
  await sw.evaluate((data) => chrome.storage.local.set({ qwallet: data }), { network: "localnet", origins: [], accounts: { localnet: {
    owner: [...legacyOwner.secretKey], signingKey: [...k.signingKey], verifyingKey: [...k.verifyingKey], receipt: k.receipt, chunkIndex: k.chunkIndex, source: k.source } } });
  const PASSWORD = "correct horse battery staple";

  const popup = await context.newPage();
  popup.on("dialog", (d) => d.accept());
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await popup.waitForSelector("#set-password", { timeout: 30_000 });
  await popup.screenshot({ path: `${shots}/0a-popup-password.png`, fullPage: true });
  const setText = await popup.textContent("#content");
  await popup.fill("#pw1", PASSWORD);
  await popup.fill("#pw2", PASSWORD);
  await popup.click("#set-password");
  await popup.waitForSelector("#smart-wallet", { timeout: 60_000 });
  const stored = await sw.evaluate(() => chrome.storage.local.get("qwallet"));
  const acct = stored.qwallet.accounts.localnet;
  const storedJson = JSON.stringify(stored);
  const secretHex = Buffer.from(legacyOwner.secretKey.subarray(0, 32)).toString("base64").slice(0, 16);
  ok(setText.includes("stored in clear") && !acct.owner && !acct.signingKey && acct.sealed?.ct && acct.ownerAddress === legacyOwner.publicKey.toBase58()
    && stored.qwallet.vault?.iterations === 600000 && !storedJson.includes(secretHex),
    `password set: the plaintext keys were encrypted (AES-256-GCM, ${Buffer.from(acct.sealed.ct, "base64").length}-byte ciphertext, PBKDF2 600,000 rounds), no secret left in storage`);
  await popup.screenshot({ path: `${shots}/0b-popup-setup.png`, fullPage: true });
  await popup.click("#faucet");
  await popup.waitForSelector("#register:not([disabled])", { timeout: 60_000 });
  await popup.click("#register");
  await popup.waitForFunction(() => document.querySelector("#status")?.textContent.startsWith("Registered"), null, { timeout: 60_000 });
  await popup.click("#setup-add");
  await popup.waitForSelector("#fund", { timeout: 15_000 });
  await popup.fill("#amount", "0.5");
  await popup.click("#fund");
  await popup.waitForFunction(() => document.querySelector("#wallet-sol")?.textContent === "0.5 SOL", null, { timeout: 60_000 });
  await popup.click("#qday");
  await popup.waitForFunction(() => document.querySelector("#status")?.textContent.startsWith("Q-Day on"), null, { timeout: 60_000 });
  const smartWallet = await popup.textContent("#smart-wallet");
  await popup.screenshot({ path: `${shots}/1-popup-ready.png`, fullPage: true });
  ok(true, `popup: migrated account got test SOL, Falcon key registered, 0.5 SOL in the quantum wallet ${smartWallet}, Q-Day on`);

  // ---- Receive: QR code, full address, off-curve proof ----
  await popup.click("#go-receive");
  await popup.waitForSelector("#qr svg", { timeout: 15_000 });
  const recvAddr = (await popup.textContent("#receive-address")).trim();
  const recvCheck = await popup.textContent("#offcurve-receive");
  await popup.screenshot({ path: `${shots}/1b-popup-receive.png` });
  ok(recvAddr === smartWallet && recvCheck.includes("off the Ed25519 curve") && !PublicKey.isOnCurve(new PublicKey(recvAddr).toBytes()),
    `Receive: QR code + full address ${recvAddr}; the popup says it's off the Ed25519 curve, and it is`);
  await popup.click("#back");

  // ---- a token in the quantum wallet shows in the list ----
  const minter = Keypair.generate();
  await conn.confirmTransaction(await conn.requestAirdrop(minter.publicKey, LAMPORTS_PER_SOL), "confirmed");
  const mint = Keypair.generate();
  const walletKey = new PublicKey(smartWallet);
  await sendAndConfirmTransaction(conn, new Transaction().add(
    SystemProgram.createAccount({ fromPubkey: minter.publicKey, newAccountPubkey: mint.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(82), space: 82, programId: TOKEN }),
    new TransactionInstruction({ programId: TOKEN, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }], data: Buffer.concat([Buffer.from([20, 6]), minter.publicKey.toBuffer(), Buffer.from([0])]) }),
    createAtaIdempotent(minter.publicKey, walletKey, mint.publicKey),
    new TransactionInstruction({ programId: TOKEN, data: Buffer.concat([Buffer.from([7]), Buffer.from(new BigUint64Array([1_000_000n]).buffer)]), keys: [
      { pubkey: mint.publicKey, isSigner: false, isWritable: true }, { pubkey: ata(walletKey, mint.publicKey), isSigner: false, isWritable: true },
      { pubkey: minter.publicKey, isSigner: true, isWritable: false }] }),
  ), [minter, mint], { commitment: "confirmed" });
  const mintShort = `${mint.publicKey.toBase58().slice(0, 4)}…${mint.publicKey.toBase58().slice(-4)}`;
  await popup.click("#refresh");
  await popup.waitForFunction((m) => document.querySelector("#tokens")?.textContent.includes(m), mintShort, { timeout: 60_000 });
  const tokensText = await popup.textContent("#tokens");
  await popup.screenshot({ path: `${shots}/1c-popup-tokens.png` });
  const amounts = await popup.$$eval("#tokens .qw-asset-amount", (els) => els.map((e) => e.textContent.trim()));
  ok(tokensText.includes("SOL") && tokensText.includes(mintShort) && amounts.includes("1"), `token list: SOL and the new token ${mintShort} with balance 1 (${amounts.join(", ")})`);

  // ---- Send SOL from the popup (built like a dApp transaction, Falcon-signed, relayed) ----
  async function sendFromPopup(asset, to, amount, shot) {
    await popup.click("#go-send");
    await popup.waitForSelector("#send-review", { timeout: 15_000 });
    await popup.waitForSelector('#send-asset option[value="SOL"]:not([data-loading])', { state: "attached", timeout: 30_000 });
    await popup.selectOption("#send-asset", asset);
    await popup.fill("#send-to", to);
    await popup.fill("#send-amount", amount);
    await popup.click("#send-review");
    await popup.waitForSelector("#send-confirm", { timeout: 60_000 });
    const reviewText = await popup.textContent("#review");
    if (shot) await popup.screenshot({ path: `${shots}/${shot}-review.png` });
    await popup.click("#send-confirm");
    await popup.waitForSelector("#send-result", { timeout: 120_000 });
    if (shot) await popup.screenshot({ path: `${shots}/${shot}-sent.png` });
    const sig = await popup.getAttribute("#send-result", "data-signature");
    await popup.click("#send-done");
    return { reviewText, sig };
  }
  const solTo = Keypair.generate().publicKey;
  const s1 = await sendFromPopup("SOL", solTo.toBase58(), "0.02", "1d-popup-send-sol");
  ok((await conn.getBalance(solTo)) === 20_000_000 && s1.reviewText.includes("0.02 SOL"), `Send SOL from the popup: 0.02 SOL arrived (${s1.sig})`);
  const tokTo = Keypair.generate().publicKey;
  const s2 = await sendFromPopup(mint.publicKey.toBase58(), tokTo.toBase58(), "0.25", "1e-popup-send-token");
  const tokBal = await conn.getTokenAccountBalance(ata(tokTo, mint.publicKey)).catch(() => null);
  ok(tokBal?.value.amount === "250000" && s2.reviewText.includes("New token account"), `Send a token from the popup: 0.25 arrived, and the review showed the new token account (${s2.sig})`);

  // ---- Activity and Settings ----
  await popup.click("#tab-activity");
  await popup.waitForFunction(() => document.querySelectorAll("#activity .qw-tx").length >= 2, null, { timeout: 60_000 });
  const actText = await popup.textContent("#activity");
  await popup.screenshot({ path: `${shots}/1f-popup-activity.png` });
  ok(actText.includes("Sent with Falcon") && actText.includes("-0.02"), "Activity: recent transactions with Falcon sends and amounts");
  await popup.click("#tab-settings");
  await popup.waitForSelector("#offcurve", { timeout: 15_000 });
  const setCheck = await popup.textContent("#offcurve");
  await popup.screenshot({ path: `${shots}/1g-popup-settings.png` });
  ok(setCheck.includes("off the Ed25519 curve") && (await popup.textContent("#settings-address")).trim() === smartWallet, "Settings: full address with the PDA explanation and off-curve check");
  await popup.click("#tab-wallet");

  // ---- the dApp ----
  const dapp = await context.newPage();
  await dapp.goto("http://127.0.0.1:8787/dapp/");
  await dapp.waitForSelector("#connect-QWallet", { timeout: 15_000 });
  ok(true, "the dApp's wallet list shows QWallet (Wallet Standard)");

  let n = 2;
  async function approve(action, name) {
    const [page] = await Promise.all([context.waitForEvent("page", { predicate: (p) => p.url().includes("approve.html"), timeout: 60_000 }), action()]);
    await page.waitForFunction(() => !document.querySelector("#content")?.textContent.includes("Loading"), null, { timeout: 60_000 });
    await page.screenshot({ path: `${shots}/${n++}-${name}.png`, fullPage: true });
    const text = await page.textContent("#content");
    await page.click("#approve");
    return text;
  }
  const waitData = (keys) => dapp.waitForFunction((ks) => ks.find((k) => document.body.dataset[k] !== undefined), keys, { timeout: 120_000 }).then((h) => h.jsonValue());

  const connectText = await approve(() => dapp.click("#connect-QWallet"), "approve-connect");
  await waitData(["connected", "connectError"]);
  const connected = await dapp.evaluate(() => document.body.dataset.connected);
  ok(connected === smartWallet && connectText.includes("127.0.0.1:8787"), `connect approved; the dApp sees ${connected}`);

  const sendText = await approve(() => dapp.click("#send-sol"), "approve-send");
  const sendKey = await waitData(["sendRecipientLamports", "sendError"]);
  const sendData = await dapp.evaluate(() => ({ ...document.body.dataset }));
  ok(sendKey === "sendRecipientLamports" && sendData.sendRecipientLamports === "10000000",
    `adapter.sendTransaction: 0.01 SOL + memo arrived (${sendData.sendSignature ?? sendData.sendError})`);
  ok(sendText.includes("Send 0.01 SOL") && sendText.includes("Memo"), `approval window listed the dApp's actions: ${sendText.replace(/\s+/g, " ").slice(0, 160)}`);
  if (sendData.sendSignature) {
    const tx = await conn.getTransaction(sendData.sendSignature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    const logs = tx?.meta?.logMessages?.join("\n") ?? "";
    ok(logs.includes("ran 3 instruction(s) (Falcon)"), `on-chain: qpt execute_pq checked Falcon and ran the dApp's instructions (${tx?.meta?.computeUnitsConsumed} CU)`);
  }

  await approve(() => dapp.click("#sign-tx"), "approve-sign");
  const signKey = await waitData(["signedRecipientLamports", "signTxError"]);
  const signData = await dapp.evaluate(() => ({ ...document.body.dataset }));
  ok(signKey === "signedRecipientLamports" && signData.signedRecipientLamports === "3000000", `adapter.signTransaction, sent by the dApp: ${signData.signedSignature ?? signData.signTxError}`);

  // ---- lock, then a dApp asks to sign: the approval window wants the password ----
  const prevSig = await dapp.evaluate(() => document.body.dataset.sendSignature);
  await popup.click("#lock");
  await popup.waitForSelector("#unlock", { timeout: 15_000 });
  const [lockedPage] = await Promise.all([
    context.waitForEvent("page", { predicate: (p) => p.url().includes("approve.html"), timeout: 60_000 }),
    dapp.click("#send-sol"),
  ]);
  await lockedPage.waitForSelector("#password", { timeout: 60_000 });
  await lockedPage.fill("#password", "wrong password 123");
  await lockedPage.click("#approve");
  await lockedPage.waitForFunction(() => document.querySelector("#error")?.textContent.length > 0, null, { timeout: 60_000 });
  const wrong = await lockedPage.textContent("#error");
  await lockedPage.fill("#password", PASSWORD);
  await lockedPage.screenshot({ path: `${shots}/${n++}-approve-locked.png`, fullPage: true });
  await lockedPage.click("#approve");
  await dapp.waitForFunction((prev) => document.body.dataset.sendSignature !== prev || document.body.dataset.sendError, prevSig, { timeout: 120_000 });
  const relockData = await dapp.evaluate((prev) => { const s = document.body.dataset.sendSignature; return s !== prev ? s : null; }, prevSig);
  ok(wrong.includes("wrong password") && !!relockData, `locked wallet: wrong password refused ("${wrong}"), right password unlocked and the transaction went through`);

  await dapp.click("#sign-message");
  await waitData(["signMessageError", "signMessageResult"]);
  const msgData = await dapp.evaluate(() => ({ ...document.body.dataset }));
  ok(msgData.signMessageSupported === "false" && !!msgData.signMessageError, `"Sign in" (signMessage) is refused cleanly: ${msgData.signMessageError}`);

  const pagesBefore = context.pages().length;
  await dapp.click("#send-big");
  await waitData(["bigError", "bigSignature"]);
  const bigData = await dapp.evaluate(() => ({ ...document.body.dataset }));
  ok(!!bigData.bigError && bigData.bigError.includes("1,232") && context.pages().length === pagesBefore,
    `too-big dApp transaction refused before any approval window: ${bigData.bigError?.slice(0, 120)}`);

  await dapp.click("#needs-signer");
  await waitData(["needsSignerError", "needsSignerSignature"]);
  const signerData = await dapp.evaluate(() => ({ ...document.body.dataset }));
  ok(!!signerData.needsSignerError, `transaction needing a new keypair is refused before any approval: ${signerData.needsSignerError}`);

  await dapp.screenshot({ path: `${shots}/${n++}-dapp-after.png`, fullPage: true });
  const lamports = await conn.getBalance(new PublicKey(smartWallet));
  console.log(`quantum wallet balance now ${lamports / 1e9} SOL`);
} finally {
  await context.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
