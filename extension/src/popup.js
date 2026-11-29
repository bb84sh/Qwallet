// QWallet popup. Before an account is ready: password, create, setup steps. Then a tabbed wallet:
//   Wallet (balance, Send / Receive / Add SOL, tokens), Activity, Settings (security, address, details, sites).
// Styled with the bb84.sh kit (theme/bb84-theme.css) plus styles.css.
import qrcode from "qrcode-generator";
import { ICONS } from "./icons.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const sol = (n) => (Math.round(n * 1e6) / 1e6).toString();
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;

let V = null; // last view() from the service worker
let screen = "wallet"; // wallet | activity | settings | send | receive | add
let assets = null; // { lamports, sol, tokens }
let review = null; // prepared send, waiting for confirmation
let sent = null; // last send result

async function ask(method, params) {
  const r = await chrome.runtime.sendMessage({ kind: "popup", method, params });
  if (r?.error) throw new Error(r.error.message);
  return r.result;
}
async function act(method, params, button) {
  $("error").textContent = "";
  if (button) { button.disabled = true; button.dataset.label = button.innerHTML; button.textContent = "Working…"; }
  try {
    V = await ask(method, params);
    render();
  } catch (e) {
    $("error").textContent = e.message;
    if (button) { button.disabled = false; button.innerHTML = button.dataset.label; }
  }
}
const go = (next) => {
  if (next !== "export-owner") hideSecret();
  if (next !== screen) { const sc = document.querySelector(".qw-scroll"); if (sc) sc.scrollTop = 0; }
  screen = next; $("error").textContent = ""; render();
};

const alertBox = (tone, title, text) => `<div class="bb84-alert bb84-alert--${tone}"><div class="bb84-alert-body"><strong>${title}</strong>${text ? `<span>${text}</span>` : ""}</div></div>`;
const hero = (title, text) => `<div class="qw-hero"><img src="icons/icon-96.png" alt=""><h2>${title}</h2><p class="qw-muted">${text}</p></div>`;
const field = (id, label, type, placeholder, autocomplete, extra = "") =>
  `<div class="bb84-field"><label for="${id}">${label}</label><input class="bb84-input" id="${id}" type="${type}" placeholder="${placeholder}" autocomplete="${autocomplete}" ${extra}></div>`;
const backBar = (title) => `<div class="qw-backbar"><button class="qw-icon-btn" id="back" aria-label="Back">${ICONS.back}</button><h2>${title}</h2></div>`;
const explorerTx = (sig) => V.explorerTx.replace("SIG", sig);
const explorerAddress = (addr) => V.explorerTx.replace("/tx/SIG", `/address/${addr}`);
const openedByDapp = new URLSearchParams(location.search).has("window");
const banners = () => (openedByDapp ? alertBox("info", "A dApp asked to connect", "Finish setting up QWallet below, then connect again on the dApp. The Console (top right) shows what happened.") : "")
  + (V.realFunds ? alertBox("warning", "Mainnet: real SOL", "QWallet is an unaudited prototype. Use small amounts.") : "")
  + (V.relayer.ok ? "" : alertBox("error", "Relayer unreachable", esc(V.relayer.error)))
  + (V.rpcError ? alertBox("error", "Can't reach the network", `${esc(V.rpcError.slice(0, 160))}. Balances may be out of date.`) : "");

// ---- header ----
function renderHeader() {
  const nets = Object.entries(V.networks);
  if (nets.filter(([, n]) => n.available).length > 1) {
    $("net").innerHTML = `<select id="network" class="qw-net-select" aria-label="Network">${nets.map(([k, n]) =>
      `<option value="${k}" ${k === V.network ? "selected" : ""} ${n.available ? "" : "disabled"}>${esc(n.label)}${n.available ? "" : " (soon)"}</option>`).join("")}</select>`;
    $("network").onchange = (e) => {
      const network = e.target.value;
      if (network === "mainnet" && !confirm("Switch to Solana mainnet? This uses real SOL. QWallet is an unaudited prototype; use small amounts.")) return act("view");
      assets = null; screen = "wallet";
      act("setNetwork", { network });
    };
  } else {
    $("net").innerHTML = `<span class="qw-net-pill"><span class="qw-dot qw-dot--on"></span>${esc(((l) => l.charAt(0).toUpperCase() + l.slice(1))((V.networks[V.network]?.label ?? V.network).replace(/ \(.*\)$/, "").replace(/^Solana /, "")))}</span>`;
  }
  $("lock").innerHTML = ICONS.lock;
  $("lock").hidden = V.vault !== "unlocked";
}

// ---- before the wallet is ready ----
function renderGate() {
  $("tabbar").hidden = true;
  if (V.vault === "none") {
    $("content").innerHTML = `${banners()}<section class="bb84-panel qw-panel">
      ${hero("Protect your keys", `${V.plaintextKeys ? "Your keys are stored in clear. Set a password and QWallet encrypts them now. " : ""}Your password encrypts your keys in this browser. It can't be recovered.`)}
      ${field("pw1", "Password", "password", "At least 10 characters", "new-password")}
      ${field("pw2", "Repeat password", "password", "Type it again", "new-password")}
      <button class="bb84-button bb84-button--primary qw-block" id="set-password">${ICONS.lock}Set password</button>
      <p class="qw-note">AES-256-GCM, key from PBKDF2 with 600,000 rounds. Locks after 15 minutes idle.</p></section>
      <details class="bb84-disclosure"><summary>Restore from a backup file <span>+</span></summary><div class="qw-main" style="padding:0 0 4px">
        <input class="bb84-input" id="restore-file" type="file" accept="application/json,.json">
        <input class="bb84-input" id="restore-password" type="password" placeholder="The backup's password" autocomplete="current-password">
        <button class="bb84-button bb84-button--secondary qw-block" id="restore">${ICONS.upload}Restore</button></div></details>${footer()}`;
    $("restore").onclick = async (e) => {
      const file = $("restore-file").files?.[0];
      if (!file) { $("error").textContent = "Choose a backup file."; return; }
      act("importBackup", { json: await file.text(), password: $("restore-password").value }, e.currentTarget);
    };
    $("set-password").onclick = (e) => {
      if ($("pw1").value !== $("pw2").value) { $("error").textContent = "The passwords don't match."; return; }
      act("setPassword", { password: $("pw1").value }, e.currentTarget);
    };
    return true;
  }
  if (V.vault === "locked") {
    $("content").innerHTML = `${banners()}<section class="bb84-panel qw-panel">
      ${hero("Welcome back", "Enter your password to unlock QWallet.")}
      ${field("password", "Password", "password", "Password", "current-password")}
      <button class="bb84-button bb84-button--primary qw-block" id="unlock">${ICONS.unlock}Unlock</button></section>${footer()}`;
    const unlock = (b) => act("unlock", { password: $("password").value }, b);
    $("unlock").onclick = (e) => unlock(e.currentTarget);
    $("password").onkeydown = (e) => { if (e.key === "Enter") unlock($("unlock")); };
    $("password").focus();
    return true;
  }
  if (!V.account) {
    renderCreate();
    return true;
  }
  if (V.account.pendingQpu) {
    renderQpuRun(V.account);
    return true;
  }
  return false;
}

// ---- create: choose where the key's randomness comes from ----
let qpuOptions = null;
let chosenSource = null;
function renderCreate() {
  const opts = qpuOptions;
  const qpuCards = !opts ? `<div class="qw-source bb84-skeleton" style="height:64px"></div>`
    : !opts.available ? ""
    : opts.backends.map((b) => `<label class="qw-source ${b.online ? "" : "qw-source--off"}">
        <input type="radio" name="source" value="qpu:${esc(b.id)}" ${b.online ? "" : "disabled"} ${chosenSource === `qpu:${b.id}` ? "checked" : ""}>
        <span class="qw-source-body"><strong>${esc(b.label)}</strong>
          <small>${b.qubits ? `${b.qubits} qubits · ` : ""}${b.online ? `online${b.queue && b.queue !== "0" ? ` · queue ${esc(b.queue)}` : ""}` : esc(b.status)}</small></span>
        <span class="qw-source-price">${esc(b.priceDisplay)}</span></label>`).join("");
  $("content").innerHTML = `${banners()}<section class="bb84-panel qw-panel">
      ${hero("Create your quantum wallet", "Your Falcon-512 key is made from measured qubits mixed with 32 random bytes from this browser. Choose where the qubits are measured.")}
      ${opts?.available ? `<p class="bb84-eyebrow">${ICONS.atom} Real quantum computer · bb84 Quantum Gateway</p>` : ""}
      <div class="qw-sources" id="sources">${qpuCards}
        <p class="bb84-eyebrow" style="margin-top:6px">Free</p>
        <label class="qw-source"><input type="radio" name="source" value="pool" ${chosenSource === "pool" ? "checked" : ""}>
          <span class="qw-source-body"><strong>QWallet seed pool</strong><small>A chunk of the relayer's QRNG pool (labelled on-chain with its real source)</small></span>
          <span class="qw-source-price">free</span></label></div>
      <button class="bb84-button bb84-button--primary qw-block" id="create" ${chosenSource ? "" : "disabled"}>${ICONS.sparkles}Continue</button>
      ${opts?.available ? `<p class="qw-note">A QPU run measures ${opts.shots} shots of 16 qubits and records a qproof receipt on-chain. It's paid in ${esc(opts.symbol)} from your owner key, and takes from seconds to minutes.</p>` : ""}
    </section>${footer()}`;
  document.querySelectorAll('input[name="source"]').forEach((r) => { r.onchange = () => { chosenSource = r.value; $("create").disabled = false; }; });
  $("create").onclick = (e) => {
    const src = chosenSource;
    if (src?.startsWith("qpu:")) act("createAccount", { source: "qpu", backend: src.slice(4) }, e.currentTarget);
    else act("createAccount", { source: "pool" }, e.currentTarget);
  };
  if (!qpuOptions) ask("qpuOptions").then((o) => {
    qpuOptions = o;
    if (!chosenSource) chosenSource = o.available ? (o.backends.find((b) => b.online) ? `qpu:${o.backends.find((b) => b.online).id}` : "pool") : "pool";
    if (!V.account) renderCreate();
  }, (e) => { qpuOptions = { available: false }; chosenSource = chosenSource ?? "pool"; $("error").textContent = `Quantum Gateway: ${e.message}`; if (!V.account) renderCreate(); });
}

// ---- the QPU run that seeds the key ----
let qpuTimer = null;
function renderQpuRun(a) {
  const p = a.pendingQpu;
  clearTimeout(qpuTimer);
  const running = !!p.jobId && !p.error;
  const qr = qrcode(0, "M");
  qr.addData(a.owner);
  qr.make();
  const step = (ok, n, title, note, extra = "") => `<li class="qw-step${ok ? " bb84-step--complete" : ""}"><span class="bb84-step-marker">${ok ? "✓" : n}</span><span>${title}${note ? `<small>${note}</small>` : ""}</span>${extra}</li>`;
  $("content").innerHTML = `${banners()}<section class="bb84-panel qw-panel">
      <div class="qw-hero"><span class="qw-qpu-badge">${ICONS.atom}</span><h2>Seed your key on ${esc(p.label)}</h2>
        <p class="qw-muted">${running ? "Your circuit is on the quantum computer. This can take from seconds to minutes; you can close this window and come back." : `One QRNG run: ${p.shots} shots of 16 qubits, paid from your owner key.`}</p></div>
      <ol class="qw-steps">
        ${step(p.enough || running, 1, `Send ${esc(p.priceDisplay)} to your owner key`, `Balance: ${esc(p.balanceDisplay)} ${esc(p.symbol)}${p.ownerSol !== null ? ` · ${sol(p.ownerSol)} SOL` : ""}`)}
        ${step(running, 2, `Run on ${esc(p.label)}`, running ? `Paid ${esc(p.paid)} · job ${esc(p.jobId)}` : `Pays ${esc(p.priceDisplay)} to the bb84 Quantum Gateway (x402)`)}
        ${step(false, 3, "Make your Falcon-512 key", "From the measured counts + 32 bytes from this browser, after checking the on-chain receipt")}
      </ol>
      ${running ? `<div class="qw-running" id="qpu-status"><span class="bb84-spinner"><span class="bb84-spinner-ring"></span></span><span>Running on ${esc(p.label)}…</span></div>`
        : `<div class="qw-owner-fund"><div class="qw-qr qw-qr--small">${qr.createSvgTag({ cellSize: 3, margin: 0, scalable: true })}</div>
            <div><p class="bb84-eyebrow">Owner key (Solana)</p><code class="qw-mono" id="owner-address">${esc(a.owner)}</code>
            <p class="qw-note">Send ${esc(p.symbol)} on ${esc(V.networks[V.network]?.label.replace(/ \(.*\)$/, "") ?? "")}. Add about 0.015 SOL too, for registering the key afterwards.</p></div></div>
          ${p.error ? alertBox("error", "The QPU run failed", esc(p.error)) : ""}
          <div class="qw-actions"><button class="bb84-button bb84-button--secondary" id="qpu-refresh">${ICONS.refresh} Refresh</button>
            <button class="bb84-button bb84-button--primary" id="qpu-run" ${p.enough ? "" : "disabled"}>${ICONS.atom}Pay ${esc(p.priceDisplay)} and run</button></div>
          ${V.relayer.faucet ? `<button class="bb84-button bb84-button--ghost qw-block" id="faucet">${ICONS.download}Test SOL for the owner key</button>` : ""}
          <button class="bb84-button bb84-button--ghost qw-block" id="qpu-pool">Use the free seed pool instead</button>`}
    </section>${footer()}`;
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = (e) => fn(e.currentTarget); };
  on("qpu-refresh", (b) => act("view", {}, b));
  on("faucet", (b) => act("faucet", {}, b));
  on("qpu-pool", (b) => { if (confirm("Use the relayer's seed pool instead of a QPU run? Nothing has been paid yet.")) act("qpuUsePool", {}, b); });
  on("qpu-run", (b) => { if (confirm(`Pay ${p.priceDisplay} from your owner key to the bb84 Quantum Gateway for one run on ${p.label}? Payments are final.`)) act("qpuRun", {}, b); });
  if (running) qpuTimer = setTimeout(() => act("qpuPoll"), 4000);
}

const footer = () => `<p class="qw-foot"><a class="bb84-text-link" href="https://www.bb84.sh" target="_blank" rel="noopener">www.bb84.sh</a> · Experimental · unaudited</p>`;

// ---- setup steps (until registered, funded and Q-Day) ----
function setupCard(a) {
  const done = a.registered && a.qday && a.walletSol > 0;
  if (done) return "";
  const step = (ok, n, title, note, button) => `<li class="qw-step${ok ? " bb84-step--complete" : ""}">
      <span class="bb84-step-marker">${ok ? "✓" : n}</span><span>${title}${note ? `<small>${note}</small>` : ""}</span>${ok ? "" : button ?? ""}</li>`;
  const btn = (id, label, enabled = true) => `<button class="bb84-button bb84-button--primary qw-small" id="${id}" ${enabled ? "" : "disabled"}>${label}</button>`;
  const enoughToRegister = a.registered || (a.ownerLamports ?? 0) >= (a.registerLamports ?? 8_710_000);
  const needSol = sol((a.registerLamports ?? 8_710_000) / 1e9);
  const ownerFunded = enoughToRegister;
  return `<section class="bb84-panel qw-panel"><p class="bb84-eyebrow">Finish setting up</p><ol class="qw-steps">
    ${V.relayer.faucet
      ? step(ownerFunded, 1, "Test SOL for the owner key", `${sol(a.ownerSol)} SOL`, btn("faucet", `${ICONS.download}Get`))
      : step(ownerFunded, 1, "Send about 0.02 SOL to your owner key", `<span class="qw-mono" id="owner-address">${esc(a.owner)}</span><br>Now: ${sol(a.ownerSol)} SOL${a.registered ? "" : ` · registering needs ${needSol}`}`, `<button class="bb84-button bb84-button--secondary qw-small" id="copy-owner">${ICONS.copy}Copy</button>`)}
    ${step(a.registered, 2, "Register the Falcon key", V.relayer.receiptReady === false ? "Waiting for the seed pool's receipt"
      : enoughToRegister ? "Records your key on-chain with its slot (keeps about 0.0087 SOL as rent)" : `Needs ${needSol} SOL on the owner key (it has ${sol(a.ownerSol)})`,
      btn("register", `${ICONS.badge}Register`, enoughToRegister && V.relayer.receiptReady !== false))}
    ${step(a.walletSol > 0, 3, "Fund the quantum wallet", "Add SOL, or receive it at the address above", btn("setup-add", `${ICONS.add}Add`, a.registered))}
    ${step(a.qday, 4, "Switch on Q-Day", "Then only Falcon signatures can move funds", btn("qday", `${ICONS.shield}Switch on`, a.registered))}
  </ol></section>`;
}

// ---- wallet tab ----
let tokenFocus = null; // mint shown on the token screen
function tokenRows() {
  if (!assets) return `<li class="qw-asset"><span class="qw-avatar bb84-skeleton"></span><span class="bb84-skeleton qw-skel-line"></span></li>`;
  const row = (symbol, name, amount, avatar, mint, badge, avatarClass = "") => `<li><button class="qw-asset qw-asset--btn" ${mint ? `data-token="${esc(mint)}"` : 'data-token="SOL"'}>
    <span class="qw-avatar ${avatarClass}">${avatar}</span><span class="qw-asset-name"><strong>${esc(symbol)}${badge ? ` <span class="qw-tag">${badge}</span>` : ""}</strong><small>${esc(name)}</small></span>
    <span class="qw-asset-amount">${esc(amount)}</span></button></li>`;
  return row("SOL", "Solana", assets.sol, `<img src="icons/solana.svg" alt="">`, null, "", "qw-avatar--sol")
    + assets.tokens.map((t) => row(t.symbol, t.name, t.amount, esc(t.symbol.slice(0, 1)), t.mint, t.mintedByYou ? "yours" : "")).join("")
    + (assets.tokens.length ? "" : `<li class="qw-asset-empty">No tokens yet. Receive SPL tokens at your quantum wallet address, or create one under More.</li>`);
}
function walletScreen(a) {
  const status = a.qday ? ["on", "Q-Day on · Falcon only"] : a.registered ? ["mid", "Registered · Q-Day off"] : ["", "Not registered"];
  const ready = a.registered;
  return `${banners()}
    <section class="qw-card">
      <div class="qw-card-top"><span class="qw-card-label">${ICONS.atom}Quantum wallet</span><span class="qw-chip">Falcon-512</span></div>
      <div class="qw-card-balance"><span id="wallet-sol">${sol(a.walletSol)} SOL</span></div>
      <div class="qw-card-address"><code id="smart-wallet">${esc(a.smartWallet)}</code><button class="qw-icon-btn qw-icon-btn--light" id="copy" title="Copy address" aria-label="Copy address">${ICONS.copy}</button></div>
      <div class="qw-card-foot"><span class="qw-chip qw-chip--soft" title="Program-derived address: off the Ed25519 curve, so no Ed25519 private key exists for it">PDA · no private key</span>
        <span class="qw-card-status"><span class="qw-dot ${status[0] ? `qw-dot--${status[0]}` : ""}"></span><span id="status">${status[1]}</span></span></div>
    </section>
    <div class="qw-actions4">
      <button class="qw-action" id="go-send" ${ready ? "" : "disabled"}>${ICONS.send}<span>Send</span></button>
      <button class="qw-action" id="go-receive">${ICONS.receive}<span>Receive</span></button>
      <button class="qw-action" id="go-swap" ${ready ? "" : "disabled"}>${ICONS.swap}<span>Swap</span></button>
      <button class="qw-action" id="go-more">${ICONS.grid}<span>More</span></button>
    </div>
    ${setupCard(a)}
    <section class="bb84-panel qw-panel"><div class="qw-section-head"><p class="bb84-eyebrow">Tokens</p>
      <button class="qw-icon-btn" id="refresh" title="Refresh" aria-label="Refresh">${ICONS.refresh}</button></div>
      <ul class="qw-assets" id="tokens">${tokenRows()}</ul></section>`;
}
async function loadAssets(force) {
  if (assets && !force) return;
  try {
    assets = await ask("assets");
    if (screen === "wallet" && $("tokens")) { $("tokens").innerHTML = tokenRows(); bindTokenRows(); }
    if (["send", "swap", "token"].includes(screen) && !review && !sent) render();
  } catch (e) { $("error").textContent = e.message; }
}
function bindTokenRows() {
  document.querySelectorAll("[data-token]").forEach((b) => { b.onclick = () => { if (b.dataset.token === "SOL") return go("send"); tokenFocus = b.dataset.token; go("token"); }; });
}

// ---- activity tab ----
const ago = (t) => {
  if (!t) return "";
  const s = Math.max(1, Math.round(Date.now() / 1000 - t));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t * 1000).toLocaleDateString();
};
function activityScreen() {
  return `<section class="bb84-panel qw-panel"><div class="qw-section-head"><p class="bb84-eyebrow">Recent activity</p>
    <a class="bb84-text-link" href="${explorerAddress(V.account.smartWallet)}" target="_blank" rel="noopener">Explorer</a></div>
    <ul class="qw-activity" id="activity"><li class="qw-asset"><span class="bb84-skeleton qw-skel-line"></span></li></ul></section>`;
}
async function loadActivity() {
  try {
    const list = await ask("activity");
    if (screen !== "activity") return;
    $("activity").innerHTML = list.length ? list.map((t) => {
      const solChange = t.changes.find((c) => c.symbol === "SOL");
      const tokens = t.changes.filter((c) => c.symbol !== "SOL");
      const incoming = t.changes.some((c) => !c.amount.startsWith("-"));
      const title = !t.ok ? "Failed" : t.kind ?? (incoming ? "Received" : t.falcon ? "Sent with Falcon" : "Sent");
      const amounts = (tokens.length ? t.changes : solChange ? [solChange] : []).map((c) => `<span class="${c.amount.startsWith("-") ? "" : "qw-plus"}">${c.amount.startsWith("-") ? "" : "+"}${esc(c.amount)} ${esc(c.symbol)}</span>`).join("");
      return `<li><a class="qw-tx" href="${explorerTx(t.signature)}" target="_blank" rel="noopener">
        <span class="qw-avatar qw-avatar--${!t.ok ? "bad" : incoming ? "in" : "out"}">${incoming ? ICONS.receive : ICONS.send}</span>
        <span class="qw-asset-name"><strong>${title}</strong><small>${esc(ago(t.time))} · ${short(t.signature)}${t.falcon ? " · Falcon" : ""}</small></span>
        <span class="qw-asset-amount">${amounts}</span></a></li>`;
    }).join("") : `<li class="qw-asset-empty">No transactions yet.</li>`;
  } catch (e) { $("error").textContent = e.message; }
}

// ---- settings tab ----
function settingsScreen(a) {
  return `${banners()}
    <section class="bb84-panel qw-panel"><p class="bb84-eyebrow">Security</p><dl>
      <div class="bb84-data-row"><dt>Q-Day</dt><dd>${a.qday ? "On: Ed25519 can't move funds" : a.registered ? `Off <button class="bb84-button bb84-button--primary qw-small" id="qday">${ICONS.shield}Switch on</button>` : "Off (register first)"}</dd></div>
      <div class="bb84-data-row"><dt>Signature</dt><dd>Falcon-512, verified on-chain by qpt</dd></div>
      <div class="bb84-data-row"><dt>Falcon key</dt><dd>${esc(a.keySource)}</dd></div>
      <div class="bb84-data-row"><dt>Keys at rest</dt><dd>AES-256-GCM · auto-lock 15 min</dd></div></dl>
      <div class="qw-actions"><button class="bb84-button bb84-button--secondary" id="backup">${ICONS.download} Backup</button>
        <button class="bb84-button bb84-button--secondary" id="lock-now">${ICONS.lock} Lock now</button></div></section>
    <section class="bb84-panel qw-panel" id="owner-section"><p class="bb84-eyebrow">Owner key (Ed25519)</p>
      <code class="qw-address-block" id="settings-owner">${esc(a.owner)}</code>
      <dl><div class="bb84-data-row"><dt>Balance</dt><dd>${sol(a.ownerSol)} SOL</dd></div></dl>
      <p class="qw-note">A normal Solana key that QWallet made for setup: it paid for registration and can top up your quantum wallet. ${a.qday ? "Q-Day is on, so it can no longer move your quantum wallet's funds." : "Until Q-Day is on, it can also move your quantum wallet's funds, so keep it safe."}</p>
      <div class="qw-actions"><button class="bb84-button bb84-button--secondary" id="owner-to-wallet" ${a.ownerSol > 0 && a.registered ? "" : "disabled"}>${ICONS.wallet}Move to quantum wallet</button>
        <button class="bb84-button bb84-button--secondary" id="go-export-owner">${ICONS.key}Export private key</button></div></section>
    <section class="bb84-panel qw-panel"><p class="bb84-eyebrow">Your address</p>
      <code class="qw-address-block" id="settings-address">${esc(a.smartWallet)}</code>
      <p class="qw-note">A program-derived address (PDA). It's off the Ed25519 curve, so no Ed25519 private key exists for it: only the qpt program can sign for it, after checking your Falcon-512 signature.</p>
      <p class="qw-check" id="offcurve">${a.offCurve ? `${ICONS.check} Checked: off the Ed25519 curve` : "On the curve (unexpected)"}</p>
      <a class="bb84-text-link" href="${explorerAddress(a.smartWallet)}" target="_blank" rel="noopener">View on Explorer</a></section>
    <details class="bb84-disclosure"><summary>Account details <span>+</span></summary><div><dl>
      <div class="bb84-data-row"><dt>Owner key</dt><dd>${esc(a.owner)} · ${sol(a.ownerSol)} SOL</dd></div>
      <div class="bb84-data-row"><dt>Entry</dt><dd>${a.registered ? `#${a.index} · slot ${a.registeredSlot}` : "not registered"}</dd></div>
      <div class="bb84-data-row"><dt>Entry account</dt><dd>${esc(a.entry)}</dd></div>
      <div class="bb84-data-row"><dt>QRNG receipt</dt><dd><a class="bb84-text-link" href="${explorerAddress(a.receipt)}" target="_blank" rel="noopener">${short(a.receipt)}</a></dd></div>
      <div class="bb84-data-row"><dt>RPC</dt><dd>${esc(a.rpc)}</dd></div>
    </dl></div></details>
    <section class="bb84-panel qw-panel"><p class="bb84-eyebrow">About</p>
      <dl><div class="bb84-data-row"><dt>QWallet by BB84</dt><dd>version ${esc(chrome.runtime.getManifest().version)}</dd></div>
      <div class="bb84-data-row"><dt>Website</dt><dd><a class="bb84-text-link" href="https://www.bb84.sh" target="_blank" rel="noopener">www.bb84.sh</a></dd></div></dl>
      <button class="bb84-button bb84-button--secondary qw-block" id="go-credits">${ICONS.info}About and credits</button></section>
    <section class="bb84-panel qw-panel"><p class="bb84-eyebrow">Connected sites</p>
      ${V.origins.length ? `<ul class="qw-sites">${V.origins.map((o) => `<li><span>${esc(o)}</span><button class="bb84-button bb84-button--ghost qw-small" data-forget="${esc(o)}">Forget</button></li>`).join("")}</ul>` : `<p class="qw-muted">No sites connected.</p>`}</section>
    ${footer()}`;
}

// ---- shared review / result (every action ends here) ----
function reviewScreen() {
  return `${backBar("Review")}<section class="bb84-panel qw-panel" id="review">
    <div class="qw-center"><p class="bb84-eyebrow">${esc(review.title)}</p><div class="qw-review-amount">${esc(review.headline)}</div></div>
    <dl>${review.rows.map(([k, v]) => `<div class="bb84-data-row"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}
    <div class="bb84-data-row"><dt>Network fee</dt><dd>up to ${esc(review.fee)} SOL, repaid to the relayer</dd></div>
    <div class="bb84-data-row"><dt>Signed with</dt><dd>Falcon-512 · one transaction</dd></div></dl>
    <details class="bb84-disclosure"><summary>What gets signed <span>+</span></summary><div><ol class="qw-list">${review.steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol></div></details>
    <div class="qw-actions"><button class="bb84-button bb84-button--secondary" id="send-edit">Edit</button><button class="bb84-button bb84-button--primary" id="send-confirm">${ICONS.check}Confirm</button></div></section>`;
}
function resultScreen() {
  return `${backBar("Done")}<section class="bb84-panel qw-panel qw-center" id="send-result" data-signature="${esc(sent.signature)}">
    <span class="qw-done">${ICONS.check}</span><h2>${esc(sent.title)}: ${esc(sent.headline)}</h2>
    <p class="qw-muted">Signed with Falcon-512 and checked on-chain${sent.units ? ` (${sent.units.toLocaleString()} compute units)` : ""}.</p>
    <a class="bb84-button bb84-button--secondary qw-block" href="${explorerTx(sent.signature)}" target="_blank" rel="noopener">${ICONS.external} View on Explorer</a>
    <button class="bb84-button bb84-button--primary qw-block" id="send-done">${ICONS.check}Done</button></section>`;
}
const assetOptions = (selected) => [`<option value="SOL" ${assets ? "" : "data-loading"} ${selected === "SOL" ? "selected" : ""}>SOL · ${assets ? `${esc(assets.sol)} available` : "loading balance"}</option>`]
  .concat((assets?.tokens ?? []).map((t) => `<option value="${esc(t.mint)}" ${selected === t.mint ? "selected" : ""}>${esc(t.symbol)} · ${esc(t.amount)} available</option>`)).join("");

// ---- send ----
function sendScreen() {
  return `${backBar("Send")}${banners()}<section class="bb84-panel qw-panel">
    <div class="bb84-field"><label for="send-asset">Asset</label><select class="bb84-input" id="send-asset">${assetOptions(tokenFocus ?? "SOL")}</select></div>
    ${field("send-to", "To", "text", "Solana address", "off", 'spellcheck="false"')}
    <div class="bb84-field"><label for="send-amount">Amount</label><div class="qw-inline"><input class="bb84-input" id="send-amount" type="text" inputmode="decimal" placeholder="0.00" autocomplete="off">
      <button class="bb84-button bb84-button--secondary qw-small" id="send-max">Max</button></div></div>
    <button class="bb84-button bb84-button--primary qw-block" id="send-review">${ICONS.eye}Review</button>
    <p class="qw-note">The send is wrapped in one Falcon-signed transaction; a relayer pays the network fee and is repaid from it.</p></section>`;
}

// ---- swap ----
const SWAP_TARGETS = [["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "USDC"], ["Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "USDT"],
  ["So11111111111111111111111111111111111111112", "SOL"], ["JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "JUP"], ["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "BONK"],
  ["J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", "JitoSOL"]];
function swapScreen() {
  if (!V.realFunds) return `${backBar("Swap")}<section class="bb84-panel qw-panel">${alertBox("warning", "Swaps are on mainnet", "QWallet swaps through Jupiter and Raydium, which have liquidity on Solana mainnet. Switch network to swap.")}</section>`;
  const from = (tokenFocus && tokenFocus !== "SOL") ? tokenFocus : "SOL";
  return `${backBar("Swap")}${banners()}<section class="bb84-panel qw-panel">
    <div class="bb84-field"><label for="swap-from">You pay</label><select class="bb84-input" id="swap-from">${assetOptions(from)}</select></div>
    <div class="bb84-field"><label for="swap-amount">Amount</label><input class="bb84-input" id="swap-amount" type="text" inputmode="decimal" placeholder="0.00" autocomplete="off"></div>
    <div class="bb84-field"><label for="swap-to">You receive</label><select class="bb84-input" id="swap-to">${SWAP_TARGETS.map(([m, sym]) => `<option value="${m}" ${sym === (from === "SOL" ? "USDC" : "SOL") ? "selected" : ""}>${sym}</option>`).join("")}<option value="custom">Other token (mint address)</option></select></div>
    <div class="bb84-field" id="swap-custom-field" hidden><label for="swap-custom">Token mint</label><input class="bb84-input" id="swap-custom" placeholder="Mint address" spellcheck="false"></div>
    <div class="bb84-field"><label for="swap-slippage">Slippage</label><select class="bb84-input" id="swap-slippage"><option value="50">0.5%</option><option value="100" selected>1%</option><option value="300">3%</option></select></div>
    <button class="bb84-button bb84-button--primary qw-block" id="swap-review">${ICONS.route}Find a route</button>
    <p class="qw-note">Routes from Jupiter, then Raydium. A quantum-wallet transaction carries a 666-byte Falcon signature, so QWallet picks the first route that still fits in Solana's 1,232 bytes.</p></section>`;
}

// ---- more: services ----
function moreScreen() {
  const tile = (id, icon, title, text) => `<button class="qw-service" id="${id}"><span class="qw-service-icon">${ICONS[icon]}</span><span><strong>${title}</strong><small>${text}</small></span></button>`;
  return `${backBar("More")}<div class="qw-services">
    ${tile("go-stake", "stake", "Stake SOL", "Native staking with a validator; your Falcon key controls the stake")}
    ${tile("go-create-token", "coin", "Create a token", "An SPL token whose mint authority is your quantum wallet")}
    ${tile("go-add", "add", "Add SOL", "Move SOL from your owner key into the quantum wallet")}
    ${tile("backup", "download", "Backup", "Download an encrypted backup of your keys")}
    ${tile("go-console", "terminal", "Console", "dApp requests, errors and your setup status, to find problems")}
  </div><p class="qw-note">Message signing ("Sign in with Solana") isn't possible: the quantum wallet has no Ed25519 key.</p>`;
}
function createTokenScreen() {
  return `${backBar("Create a token")}${banners()}<section class="bb84-panel qw-panel">
    ${field("token-symbol", "Symbol (shown in QWallet only)", "text", "e.g. QBIT", "off", 'maxlength="10"')}
    ${field("token-decimals", "Decimals", "number", "6", "off", 'value="6" min="0" max="9"')}
    ${field("token-supply", "Initial supply (minted to you)", "text", "1000000", "off", 'inputmode="decimal"')}
    <button class="bb84-button bb84-button--primary qw-block" id="token-review">${ICONS.eye}Review</button>
    <p class="qw-note">Mint authority: your quantum wallet, so only a Falcon-512 signature can ever mint more. No freeze authority. Created at an address derived from your wallet, so no extra key is needed. On-chain name and logo (token metadata) aren't set yet.</p></section>`;
}
function tokenScreen() {
  const t = assets?.tokens.find((x) => x.mint === tokenFocus);
  if (!t) return `${backBar("Token")}<section class="bb84-panel qw-panel"><p class="qw-muted">Loading…</p></section>`;
  return `${backBar(t.symbol)}<section class="bb84-panel qw-panel">
    <div class="qw-center"><span class="qw-avatar qw-avatar--big">${esc(t.symbol.slice(0, 1))}</span><div class="qw-review-amount">${esc(t.amount)} ${esc(t.symbol)}</div></div>
    <dl><div class="bb84-data-row"><dt>Mint</dt><dd>${esc(t.mint)}</dd></div><div class="bb84-data-row"><dt>Mint authority</dt><dd>${t.mintedByYou ? "your quantum wallet" : "someone else"}</dd></div></dl>
    <div class="qw-actions"><button class="bb84-button bb84-button--secondary" id="token-send">${ICONS.send}Send</button><button class="bb84-button bb84-button--secondary" id="token-swap">${ICONS.swap}Swap</button></div>
    ${field("token-amount", "Amount", "text", "0.00", "off", 'inputmode="decimal"')}
    <div class="qw-actions">${t.mintedByYou ? `<button class="bb84-button bb84-button--primary" id="token-mint">${ICONS.add}Mint more</button>` : ""}<button class="bb84-button bb84-button--secondary" id="token-burn">${ICONS.flame}Burn</button></div></section>`;
}
let stakeData = null;
function stakeScreen() {
  const list = stakeData?.accounts;
  const vals = stakeData?.validators;
  return `${backBar("Stake SOL")}${banners()}<section class="bb84-panel qw-panel"><p class="bb84-eyebrow">Your stake</p>
      ${!list ? `<div class="bb84-skeleton qw-skel-line" style="height:14px"></div>` : list.length ? `<ul class="qw-sites" id="stake-list">${list.map((x) => `<li><span><strong>${esc(x.sol)} SOL</strong> · ${esc(x.state)}<br><small class="qw-mono">${esc(x.address)}</small></span>
        ${x.state === "active" || x.state === "activating" ? `<button class="bb84-button bb84-button--secondary qw-small" data-unstake="${esc(x.address)}">Unstake</button>` : ""}
        ${x.state === "inactive" || x.state === "not delegated" ? `<button class="bb84-button bb84-button--secondary qw-small" data-withdraw="${esc(x.address)}">Withdraw</button>` : ""}</li>`).join("")}</ul>` : `<p class="qw-muted">No stake yet.</p>`}</section>
    <section class="bb84-panel qw-panel"><p class="bb84-eyebrow">New stake</p>
      <div class="bb84-field"><label for="stake-vote">Validator</label><select class="bb84-input" id="stake-vote">${vals ? vals.map((v) => `<option value="${esc(v.vote)}">${short(v.vote)} · ${v.commission}% fee · ${v.stakeSol.toLocaleString()} SOL staked</option>`).join("") : `<option>Loading validators…</option>`}</select></div>
      ${field("stake-amount", "Amount (SOL)", "text", "1", "off", 'inputmode="decimal"')}
      <button class="bb84-button bb84-button--primary qw-block" id="stake-review" ${vals ? "" : "disabled"}>${ICONS.eye}Review</button>
      <p class="qw-note">A stake account at an address derived from your wallet; staker and withdrawer are your quantum wallet. Mainnet's minimum stake is 1 SOL. Validators listed by stake (top 25).</p></section>`;
}
async function loadStake() {
  try {
    const [accounts, validators] = await Promise.all([ask("stakeAccounts"), stakeData?.validators ? stakeData.validators : ask("validators")]);
    stakeData = { accounts, validators };
    if (screen === "stake" && !review && !sent) render();
  } catch (e) { $("error").textContent = e.message; }
}

// ---- receive ----
function receiveScreen(a) {
  const qr = qrcode(0, "M");
  qr.addData(a.smartWallet);
  qr.make();
  return `${backBar("Receive")}<section class="bb84-panel qw-panel qw-center">
    <div class="qw-qr" id="qr">${qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true })}<img src="icons/icon-48.png" alt="" class="qw-qr-logo"></div>
    <p class="bb84-eyebrow">Your quantum wallet address</p>
    <code class="qw-address-block" id="receive-address">${esc(a.smartWallet)}</code>
    <button class="bb84-button bb84-button--primary qw-block" id="copy-address">${ICONS.copy} Copy address</button>
    <p class="qw-note">Send SOL or SPL tokens on ${esc(V.networks[V.network]?.label.replace(/ \(.*\)$/, "") ?? "Solana")} to this address. Only your Falcon-512 key can move them.</p>
    <p class="qw-check" id="offcurve-receive">${a.offCurve ? `${ICONS.check} PDA, off the Ed25519 curve: no Ed25519 private key exists` : ""}</p></section>`;
}

// ---- add SOL from the owner key ----
function addScreen(a) {
  return `${backBar("Add SOL")}<section class="bb84-panel qw-panel">
    <p class="qw-note">Moves SOL from your owner key (Ed25519, used for setup) into the quantum wallet. You can also receive SOL straight to the quantum wallet address.</p>
    <dl><div class="bb84-data-row"><dt>Owner key</dt><dd>${esc(a.owner)}</dd></div><div class="bb84-data-row"><dt>Available</dt><dd>${sol(a.ownerSol)} SOL</dd></div></dl>
    <div class="qw-inline"><input class="bb84-input" id="amount" type="number" min="0" step="0.1" value="0.5" aria-label="Amount in SOL">
      <button class="bb84-button bb84-button--primary" id="fund" ${a.registered ? "" : "disabled"}>${ICONS.wallet}Move to quantum wallet</button></div></section>`;
}

// ---- about and credits ----
let credits = null;
function creditsScreen() {
  const item = (mark, title, text) => `<li><span class="qw-credit-mark ${mark.cls ?? ""}">${mark.html}</span><span><strong>${title}</strong>${text}</span></li>`;
  const libs = credits?.npm ?? [];
  return `${backBar("About and credits")}
    <section class="bb84-panel qw-panel"><p class="bb84-eyebrow">QWallet</p><ul class="qw-credits">
      ${item({ html: '<img src="icons/icon-96.png" alt="">' }, "QWallet by BB84", `Version ${esc(chrome.runtime.getManifest().version)}. The BB84 logo and name belong to BB84. <a class="bb84-text-link" href="https://www.bb84.sh" target="_blank" rel="noopener">www.bb84.sh</a>`)}
    </ul></section>
    <section class="bb84-panel qw-panel"><p class="bb84-eyebrow">Logos, icons and fonts</p><ul class="qw-credits">
      ${item({ html: '<img src="icons/solana.svg" alt="">', cls: "qw-avatar--sol" }, "Solana logo", "A trademark of the Solana Foundation, shown only to identify SOL. QWallet isn't affiliated with or endorsed by the Solana Foundation.")}
      ${item({ html: ICONS.grid }, "Lucide icons", 'Interface icons from Lucide (lucide.dev), ISC License. <a class="bb84-text-link" href="https://lucide.dev" target="_blank" rel="noopener">lucide.dev</a> · <a class="bb84-text-link" href="licenses/THIRD-PARTY.txt" target="_blank">License</a>')}
      ${item({ html: '<b style="font:600 13px var(--bb84-font)">Aa</b>' }, "Geist", 'By Vercel, SIL Open Font License 1.1. <a class="bb84-text-link" href="licenses/Geist-OFL.txt" target="_blank">License</a>')}
      ${item({ html: '<b style="font:400 12px var(--bb84-mono)">{}</b>' }, "JetBrains Mono", 'By JetBrains, SIL Open Font License 1.1. <a class="bb84-text-link" href="licenses/JetBrains-Mono-OFL.txt" target="_blank">License</a>')}
    </ul></section>
    <section class="bb84-panel qw-panel"><p class="bb84-eyebrow">Post-quantum and quantum</p><ul class="qw-credits">
      ${item({ html: ICONS.lock }, "Falcon-512", "Keys and signatures in the browser: falcon-rust 0.3.1 (MIT). Checked on-chain by the qpt program with solana-falcon512 by blueshift (MIT).")}
      ${item({ html: ICONS.atom }, "Quantum hardware", "QPU runs through the bb84 Quantum Gateway on Amazon Braket (Rigetti, IQM). Names and trademarks belong to their owners.")}
    </ul></section>
    <section class="bb84-panel qw-panel"><p class="bb84-eyebrow">Open-source code in QWallet (${libs.length})</p>
      ${credits ? `<ul class="qw-libs">${libs.map((l) => `<li><span>${esc(l.name)} ${esc(l.version)}</span><span class="qw-lic">${esc(l.license)}</span></li>`).join("")}</ul>` : '<span class="bb84-skeleton qw-skel-line" style="height:12px"></span>'}
      <a class="bb84-button bb84-button--secondary qw-block" href="licenses/THIRD-PARTY.txt" target="_blank">${ICONS.external} Full license texts</a></section>`;
}
function loadCredits() {
  if (credits) return;
  fetch("licenses/credits.json").then((r) => r.json()).then((c) => { credits = c; if (screen === "credits") render(); }, () => {});
}

// ---- export the owner key ----
let exported = null;
let exportTimer = null;
function exportOwnerScreen(a) {
  if (exported) {
    return `${backBar("Owner private key")}<section class="bb84-panel qw-panel">
      <div class="bb84-alert bb84-alert--warning"><div class="bb84-alert-body"><strong>Never share this key</strong>
        <span>Anyone who has it can take the owner key's SOL${a.qday ? "" : ", and until Q-Day is on, your quantum wallet's funds"}. QWallet will never ask you for it.</span></div></div>
      <div class="bb84-field"><label>Private key (Phantom, Solflare: "Import private key")</label>
        <code class="qw-address-block qw-secret" id="owner-secret">${esc(exported.base58)}</code>
        <button class="bb84-button bb84-button--secondary qw-block" id="copy-secret">${ICONS.copy} Copy private key</button></div>
      <details class="bb84-disclosure"><summary>solana-keygen format (JSON) <span>+</span></summary><div>
        <code class="qw-address-block qw-secret" id="owner-json">${esc(exported.json)}</code>
        <button class="bb84-button bb84-button--secondary qw-block" id="copy-json">${ICONS.copy} Copy JSON</button></div></details>
      <dl><div class="bb84-data-row"><dt>Address</dt><dd>${esc(exported.address)}</dd></div></dl>
      <p class="qw-note">This is only the owner key. Your quantum wallet (${short(a.smartWallet)}) has no private key: it's controlled by your Falcon-512 key, which stays in QWallet and is in your encrypted Backup. Hidden again in 60 seconds.</p>
      <button class="bb84-button bb84-button--primary qw-block" id="hide-secret">${ICONS.eyeOff}Hide</button></section>`;
  }
  return `${backBar("Export owner key")}<section class="bb84-panel qw-panel">
    <div class="bb84-alert bb84-alert--warning"><div class="bb84-alert-body"><strong>You're about to reveal a private key</strong>
      <span>Do it only on your own computer, with nobody watching your screen. Anyone with this key can take the owner key's SOL${a.qday ? "" : ", and until Q-Day is on, your quantum wallet's funds"}.</span></div></div>
    <dl><div class="bb84-data-row"><dt>Owner key</dt><dd>${esc(a.owner)}</dd></div></dl>
    ${field("export-password", "Your QWallet password", "password", "Password", "current-password")}
    <button class="bb84-button bb84-button--primary qw-block" id="show-secret">${ICONS.eye}Show private key</button>
    <p class="qw-note">Your quantum wallet itself has no private key to export: it's a program address controlled by your Falcon-512 key.</p></section>`;
}
function hideSecret() { exported = null; clearTimeout(exportTimer); }

// ---- console: dApp requests, errors, setup status ----
let consoleData = null;
let consoleBack = "wallet";
const STATE_LABEL = { "ready": "Ready for dApps", "no-account": "No account yet", "needs-password": "Password not set",
  "qpu-pending": "Key still being made on a QPU", "not-registered": "Not registered yet", "network-error": "Can't reach the network" };
function consoleText(d) {
  const lines = [`QWallet ${d.version} console, ${new Date().toISOString()}`, `status: ${d.status.state}: ${d.status.fix ?? "ready"}`,
    ...Object.entries(d.status).filter(([k]) => !["state", "fix"].includes(k)).map(([k, v]) => `  ${k}: ${v}`), ""];
  for (const e of d.entries) {
    lines.push(`${new Date(e.t).toISOString()} ${e.level.toUpperCase()} ${e.origin ?? e.source ?? ""} ${e.method ?? ""} ${e.text}`);
    if (e.detail) lines.push(`  ${JSON.stringify(e.detail)}`);
  }
  return lines.join("\n");
}
function consoleScreen() {
  const d = consoleData;
  const head = `<div class="qw-backbar"><button class="qw-icon-btn" id="console-back" aria-label="Back">${ICONS.back}</button><h2>Console</h2></div>`;
  if (!d) return `${head}<section class="bb84-panel qw-panel"><span class="bb84-skeleton qw-skel-line" style="height:14px"></span></section>`;
  const st = d.status;
  const tone = st.state === "ready" ? "success" : st.state === "network-error" ? "error" : "warning";
  const time = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const host = (o) => { try { return new URL(o).host; } catch { return o ?? ""; } };
  return `${head}
    <div class="bb84-alert bb84-alert--${tone}" id="console-status"><div class="bb84-alert-body"><strong>${esc(STATE_LABEL[st.state] ?? st.state)}</strong>
      ${st.fix ? `<span>${esc(st.fix)}</span>` : `<span>${esc(st.smartWallet ?? "")}</span>`}</div></div>
    <section class="bb84-panel qw-panel"><div class="qw-section-head"><p class="bb84-eyebrow">dApp requests and errors · newest first</p></div>
      <ul class="qw-log" id="console-log">${d.entries.length ? d.entries.map((e) => `<li class="qw-log-${esc(e.level)}">
        <div class="qw-log-head"><span class="qw-log-time">${time(e.t)}</span><span class="qw-log-where">${esc(host(e.origin) || e.source || "")}${e.method ? ` · ${esc(e.method)}` : ""}</span></div>
        <div class="qw-log-text">${esc(e.text)}</div>
        ${e.detail ? `<details><summary>details</summary><pre>${esc(JSON.stringify(e.detail, null, 1))}</pre></details>` : ""}</li>`).join("")
        : `<li class="qw-asset-empty">Nothing yet. Connect QWallet to a dApp, and every request and error shows up here.</li>`}</ul>
      <div class="qw-actions"><button class="bb84-button bb84-button--secondary" id="console-copy">${ICONS.copy} Copy all</button>
        <button class="bb84-button bb84-button--secondary" id="console-refresh">${ICONS.refresh} Refresh</button>
        <button class="bb84-button bb84-button--ghost" id="console-clear">Clear</button></div>
      <p class="qw-note">No keys, passwords or transaction contents are logged. More detail: chrome://extensions → QWallet → "service worker" → Console.</p></section>`;
}
function bindConsole() {
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = (e) => fn(e.currentTarget); };
  on("console-back", () => go(consoleBack === "console" ? "wallet" : consoleBack));
  on("console-refresh", () => { consoleData = null; render(); });
  on("console-clear", async () => { consoleData = await ask("clearConsole"); render(); });
  on("console-copy", async (b) => { await navigator.clipboard.writeText(consoleText(consoleData)).catch(() => {}); b.textContent = "Copied"; setTimeout(() => render(), 1200); });
  if (!consoleData) ask("consoleLog").then((d) => { consoleData = d; if (screen === "console") render(); }, (e) => { $("error").textContent = e.message; });
}

// ---- render ----
const SCREENS = { wallet: walletScreen, activity: activityScreen, settings: settingsScreen, send: sendScreen, receive: receiveScreen, add: addScreen,
  swap: swapScreen, more: moreScreen, "create-token": createTokenScreen, token: tokenScreen, stake: stakeScreen, "export-owner": exportOwnerScreen, credits: creditsScreen };
function render() {
  if (!V) return;
  renderHeader();
  if (screen === "console") {
    $("tabbar").hidden = true;
    $("content").innerHTML = consoleScreen();
    bindConsole();
    return;
  }
  if (renderGate()) return;
  const a = V.account;
  const tabs = ["wallet", "activity", "settings"];
  $("tabbar").hidden = false;
  for (const t of tabs) {
    const b = $(`tab-${t}`);
    b.innerHTML = `${ICONS[t]}<span>${t[0].toUpperCase()}${t.slice(1)}</span>`;
    const parent = ["export-owner", "credits"].includes(screen) ? "settings" : tabs.includes(screen) ? screen : "wallet";
    b.setAttribute("aria-current", t === parent ? "page" : "false");
    b.onclick = () => { review = null; sent = null; tokenFocus = null; go(t); };
  }
  $("content").innerHTML = sent ? resultScreen() : review ? reviewScreen() : SCREENS[screen](a);
  bind(a);
  if (screen === "wallet" && !review && !sent) { loadAssets(false); bindTokenRows(); }
  if (["send", "swap", "token"].includes(screen) && !assets) loadAssets(false);
  if (screen === "activity") loadActivity();
  if (screen === "stake" && !stakeData && !review && !sent) loadStake();
}

async function prepare(method, params, b) {
  $("error").textContent = "";
  const original = b.innerHTML; // restored as markup on error (buttons can hold icons)
  b.disabled = true; b.textContent = method === "prepareSwap" ? "Finding a route that fits…" : "Checking…";
  try {
    const r = await ask(method, params);
    review = method === "prepareSend" ? { id: r.id, title: "Send", headline: `${r.amount} ${r.symbol}`, fee: r.fee, steps: r.steps,
      rows: [["To", r.to], ...(r.createsAccount ? [["New token account", `${sol(r.rentLamports / 1e9)} SOL rent (the recipient has none for this token)`]] : [])] } : r;
    render();
  } catch (e) { $("error").textContent = e.message; b.disabled = false; b.innerHTML = original; }
}

function bind(a) {
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = (e) => fn(e.currentTarget); };
  const val = (id) => $(id)?.value;
  const copy = async (b, text) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    const before = b.innerHTML; b.innerHTML = `${ICONS.check}${b.textContent.trim() ? " Copied" : ""}`; setTimeout(() => { b.innerHTML = before; }, 1200);
  };
  on("back", () => { const from = screen; review = null; sent = null; if (from !== "token") tokenFocus = null; go(from === "export-owner" || from === "credits" ? "settings" : ["create-token", "stake", "add"].includes(from) ? "more" : "wallet"); });
  on("copy", (b) => copy(b, a.smartWallet));
  on("copy-address", (b) => copy(b, a.smartWallet));
  on("go-send", () => go("send"));
  on("go-receive", () => go("receive"));
  on("go-swap", () => go("swap"));
  on("go-more", () => go("more"));
  on("go-add", () => go("add"));
  on("setup-add", () => go("add"));
  on("go-stake", () => { stakeData = null; go("stake"); });
  on("go-console", () => { consoleBack = "more"; consoleData = null; go("console"); });
  on("go-export-owner", () => { hideSecret(); go("export-owner"); });
  on("go-credits", () => { loadCredits(); go("credits"); });
  on("owner-to-wallet", () => go("add"));
  on("show-secret", async (b) => {
    $("error").textContent = "";
    const label = b.innerHTML;
    b.disabled = true; b.textContent = "Checking…";
    try {
      exported = await ask("exportOwnerKey", { password: $("export-password").value });
      clearTimeout(exportTimer);
      exportTimer = setTimeout(() => { hideSecret(); if (screen === "export-owner") render(); }, 60_000);
      render();
    } catch (e) { $("error").textContent = e.message; b.disabled = false; b.innerHTML = label; }
  });
  on("copy-secret", (b) => copy(b, exported.base58));
  on("copy-json", (b) => copy(b, exported.json));
  on("hide-secret", () => { hideSecret(); go("settings"); });
  on("copy-owner", (b) => copy(b, a.owner));
  on("go-create-token", () => go("create-token"));
  on("refresh", () => { assets = null; render(); loadAssets(true); });
  on("faucet", (b) => act("faucet", {}, b));
  on("register", (b) => act("register", {}, b));
  on("fund", async (b) => { await act("fund", { sol: val("amount") }, b); if (!$("error").textContent) { assets = null; go("wallet"); } });
  on("qday", (b) => { if (confirm("Switch on Q-Day? After this the owner's Ed25519 key can never move the funds again; only Falcon signatures can.")) act("enableQday", {}, b); });
  on("lock-now", (b) => act("lock", {}, b));
  on("backup", async () => {
    try {
      const json = await ask("exportBackup");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      link.download = `qwallet-backup-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
    } catch (e) { $("error").textContent = e.message; }
  });
  document.querySelectorAll("[data-forget]").forEach((b) => { b.onclick = () => act("forgetSite", { origin: b.dataset.forget }, b); });
  // send
  on("send-max", () => {
    const asset = val("send-asset");
    if (asset === "SOL") $("send-amount").value = Math.max(0, (assets?.lamports ?? 0) - 25_000) / 1e9 + ""; // leaves the fee
    else $("send-amount").value = assets?.tokens.find((t) => t.mint === asset)?.amount ?? "";
  });
  on("send-review", (b) => prepare("prepareSend", { asset: val("send-asset"), to: val("send-to"), amount: val("send-amount") }, b));
  // swap
  const toSel = $("swap-to");
  if (toSel) toSel.onchange = () => { $("swap-custom-field").hidden = toSel.value !== "custom"; };
  on("swap-review", (b) => {
    const input = val("swap-from") === "SOL" ? "So11111111111111111111111111111111111111112" : val("swap-from");
    const output = val("swap-to") === "custom" ? val("swap-custom").trim() : val("swap-to");
    prepare("prepareSwap", { input, output, amount: val("swap-amount"), slippageBps: Number(val("swap-slippage")) }, b);
  });
  // tokens
  on("token-review", (b) => prepare("prepareCreateToken", { symbol: val("token-symbol"), decimals: val("token-decimals"), supply: val("token-supply") }, b));
  on("token-send", () => go("send"));
  on("token-swap", () => go("swap"));
  on("token-mint", (b) => prepare("prepareMint", { mint: tokenFocus, amount: val("token-amount") }, b));
  on("token-burn", (b) => { if (confirm("Burn these tokens? They're removed from the supply for good.")) prepare("prepareBurn", { mint: tokenFocus, amount: val("token-amount") }, b); });
  // staking
  on("stake-review", (b) => prepare("prepareStake", { vote: val("stake-vote"), amount: val("stake-amount") }, b));
  document.querySelectorAll("[data-unstake]").forEach((b) => { b.onclick = () => prepare("prepareUnstake", { address: b.dataset.unstake }, b); });
  document.querySelectorAll("[data-withdraw]").forEach((b) => { b.onclick = () => prepare("prepareWithdrawStake", { address: b.dataset.withdraw }, b); });
  // review / result
  on("send-edit", () => { review = null; render(); });
  on("send-confirm", async (b) => {
    $("error").textContent = "";
    const label = b.innerHTML;
    b.disabled = true; b.textContent = "Signing with Falcon…";
    try {
      const r = await ask("confirmOp", { id: review.id });
      sent = { ...r, title: review.title, headline: review.headline };
      review = null; assets = null; stakeData = null;
      V = await ask("view");
      render();
    } catch (e) { $("error").textContent = e.message; b.disabled = false; b.innerHTML = label; }
  });
  on("send-done", () => { sent = null; tokenFocus = null; go("wallet"); });
}

$("lock").onclick = (e) => act("lock", {}, e.currentTarget);
$("console").innerHTML = ICONS.terminal;
$("console").onclick = () => { consoleBack = screen === "console" ? consoleBack : screen; consoleData = null; review = null; sent = null; go("console"); };
act("view");
