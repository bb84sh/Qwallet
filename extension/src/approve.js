// Approval window for a connection or a transaction from a dApp. Styled with the bb84.sh kit.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
import { ICONS } from "./icons.js";
const id = new URLSearchParams(location.search).get("id");
$("approve").innerHTML = `${ICONS.check}Approve`;
$("reject").innerHTML = `${ICONS.close}Reject`;

const r = await chrome.runtime.sendMessage({ kind: "approval-get", id });
const req = r?.result;
const row = (k, v) => `<div class="bb84-data-row"><dt>${k}</dt><dd>${v}</dd></div>`;
const request = (title) => `<div class="qw-request"><p class="bb84-eyebrow">Request from</p><div class="qw-origin">${esc(req.origin)}</div><h2 style="margin-top:6px">${title}</h2></div>`;
const warn = req?.realFunds ? `<div class="bb84-alert bb84-alert--warning"><div class="bb84-alert-body"><strong>Mainnet: real SOL</strong></div></div>` : "";

if (!req) {
  $("content").innerHTML = `<section class="bb84-panel qw-panel"><p class="qw-muted">This request is no longer pending.</p></section>`;
  $("approve").disabled = true;
} else if (req.kind === "connect") {
  $("content").innerHTML = `<div class="qw-main" style="padding:0">${request("Connect to this site?")}
    <section class="bb84-panel qw-panel"><p class="bb84-eyebrow">The site will see your quantum wallet</p>
      <code style="font:11px/1.45 var(--bb84-mono);overflow-wrap:anywhere">${esc(req.address)}</code>
      <dl>${row("Network", esc(req.network))}</dl></section>
    <p class="qw-note">It can then ask you to approve transactions. It can't move funds without your approval.</p></div>`;
} else {
  const steps = req.steps.map((s, i) => `<li class="${i === req.steps.length - 1 ? "qw-fee" : ""}">${esc(s)}</li>`).join("");
  $("content").innerHTML = `<div class="qw-main" style="padding:0">${request(req.kind === "signTransaction" ? "Sign a transaction" : "Send a transaction")}
    ${warn}
    <section class="bb84-panel qw-panel"><p class="bb84-eyebrow">Your quantum wallet will</p><ol class="qw-list" id="steps">${steps}</ol>
      <p class="qw-note">The last step repays the relayer's network fee.</p></section>
    <section class="bb84-panel qw-panel"><dl>${row("Network", esc(req.network))}${row("Signed with", "Falcon-512 · one transaction")}${row("Q-Day", req.qday ? "on" : "off")}</dl></section>
    ${req.locked ? `<section class="bb84-panel qw-panel"><div class="bb84-field"><label for="password">QWallet is locked</label>
      <input class="bb84-input" id="password" type="password" placeholder="Password" autocomplete="current-password"></div></section>` : ""}
    <p class="bb84-field-error" id="error" role="alert"></p></div>`;
  if (req.locked) $("password").focus();
}

const decide = (approved) => chrome.runtime.sendMessage({ kind: "approval-decide", id, approved }).then(() => window.close());
$("approve").onclick = async () => {
  if (req?.locked) {
    $("approve").disabled = true;
    const u = await chrome.runtime.sendMessage({ kind: "approval-unlock", password: $("password").value });
    if (u?.error) { $("error").textContent = u.error.message === "wrong password" ? "wrong password" : u.error.message; $("approve").disabled = false; return; }
  }
  decide(true);
};
$("reject").onclick = () => decide(false);
