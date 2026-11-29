// Falcon-512 keygen and signing from falcon/wasm (falcon-rust, the same code as qpt-keys), for Node
// and the browser. `getWasm` returns the module bytes. Signing randomness: crypto.getRandomValues.
// The wasm signs "bb84-qpt-withdraw-v1" || message, which is what qpt's blueshift build verifies.
let wasm;

export async function loadFalcon(getWasm) {
  if (wasm) return wasm;
  let memory;
  const imports = { env: { random_fill: (ptr, len) => crypto.getRandomValues(new Uint8Array(memory.buffer, ptr, len)) } };
  const { instance } = await WebAssembly.instantiate(await getWasm(), imports);
  memory = instance.exports.memory;
  wasm = instance.exports;
  return wasm;
}

function put(x, bytes) {
  const ptr = x.alloc(bytes.length);
  new Uint8Array(x.memory.buffer, ptr, bytes.length).set(bytes);
  return [ptr, bytes.length];
}
const out = (x) => new Uint8Array(x.memory.buffer, x.out_ptr(), x.out_len()).slice();
const loaded = () => {
  if (!wasm) throw new Error("Falcon wasm not loaded");
  return wasm;
};

/** Key pair from a 32-byte seed: { signingKey (1281 B), verifyingKey (897 B) }. */
export function keygen(seed) {
  const x = loaded();
  const [ptr, len] = put(x, seed);
  const skLen = x.keygen(ptr);
  x.dealloc(ptr, len);
  const both = out(x);
  return { signingKey: both.slice(0, skLen), verifyingKey: both.slice(skLen) };
}

/** 666-byte Falcon-512 signature. */
export function sign(signingKey, message) {
  const x = loaded();
  const [skPtr, skLen] = put(x, signingKey);
  const [mPtr, mLen] = put(x, message);
  const status = x.sign(skPtr, skLen, mPtr, mLen);
  x.dealloc(skPtr, skLen);
  x.dealloc(mPtr, mLen);
  if (status !== 0) throw new Error("Falcon signing failed: bad signing key");
  return out(x);
}
