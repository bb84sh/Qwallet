// qwallet's key vault: secrets encrypted at rest, unlocked with the wallet password.
//
// chrome.storage.local keeps only ciphertext and public data:
//   vault   { salt, iterations, check }      one password for the wallet (PBKDF2-SHA256 -> 256-bit key)
//   sealed  { iv, ct }                        AES-256-GCM of (owner Ed25519 secret 64 B || Falcon signing key),
//                                             bound to its network and owner address as associated data
// chrome.storage.session (memory only, extension contexts only) keeps the derived key while unlocked.
// It's cleared after LOCK_AFTER_MS without use, on Lock, and when the browser closes.
export const ITERATIONS = 600_000; // OWASP's 2023+ figure for PBKDF2-HMAC-SHA256
export const LOCK_AFTER_MS = 15 * 60_000;
export const MIN_PASSWORD = 10;

const enc = new TextEncoder();
const b64 = (u8) => { let s = ""; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const CHECK = "qwallet-vault-check-v1";
export const accountAad = (network, ownerAddress) => `qwallet-v1|${network}|${ownerAddress}`;

try { chrome.storage.session.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" }); } catch {}

async function derive(password, salt, iterations) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, 256));
}
const aes = (raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

export async function seal(raw, plaintext, aad) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, await aes(raw), plaintext));
  return { iv: b64(iv), ct: b64(ct) };
}
export async function open(raw, sealed, aad) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(sealed.iv), additionalData: enc.encode(aad) }, await aes(raw), unb64(sealed.ct)));
}

/** A new vault for `password`; returns { vault, raw }. */
export async function createVault(password) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) throw new Error(`use a password of at least ${MIN_PASSWORD} characters`);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const raw = await derive(password, salt, ITERATIONS);
  return { vault: { salt: b64(salt), iterations: ITERATIONS, check: await seal(raw, enc.encode(CHECK), CHECK) }, raw };
}

/** The vault key for `password`, or an error if it's wrong. */
export async function unlockVault(vault, password) {
  const raw = await derive(password, unb64(vault.salt), vault.iterations);
  try {
    await open(raw, vault.check, CHECK);
  } catch {
    throw Object.assign(new Error("wrong password"), { code: "WRONG_PASSWORD" });
  }
  return raw;
}

// ---- session (unlocked state) ----
export async function remember(raw) {
  await chrome.storage.session.set({ qwalletKey: { raw: b64(raw), expires: Date.now() + LOCK_AFTER_MS } });
}
/** The vault key if unlocked (and extends the idle timer), else null. */
export async function sessionKey() {
  const { qwalletKey } = await chrome.storage.session.get("qwalletKey");
  if (!qwalletKey || Date.now() > qwalletKey.expires) {
    if (qwalletKey) await chrome.storage.session.remove("qwalletKey");
    return null;
  }
  qwalletKey.expires = Date.now() + LOCK_AFTER_MS;
  await chrome.storage.session.set({ qwalletKey });
  return unb64(qwalletKey.raw);
}
export const forget = () => chrome.storage.session.remove("qwalletKey");
