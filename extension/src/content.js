// Bridge between the dApp page (inject.js) and the extension's service worker. The service worker
// takes the dApp's origin from the browser (sender.origin), not from this message.
window.addEventListener("message", async (e) => {
  if (e.source !== window || e.data?.source !== "qwallet-page") return;
  const { id, method, params } = e.data;
  const reply = (body) => window.postMessage({ source: "qwallet-content", id, ...body }, "*");
  try {
    const r = await chrome.runtime.sendMessage({ kind: "dapp", method, params });
    reply(r?.error ? { error: r.error } : { result: r?.result });
  } catch (err) {
    reply({ error: { message: String(err?.message ?? err) } });
  }
});
