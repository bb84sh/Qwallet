// The Falcon-512 check of qpt's blueshift build (solana-falcon512 0.1.2, the mainnet program's crate),
// from falcon-verify/ compiled to WebAssembly. The relayer uses it to reject bad signatures for free.
let x;

export async function loadVerifier(getWasm) {
  if (x) return;
  const { instance } = await WebAssembly.instantiate(await getWasm(), {});
  x = instance.exports;
}

/** true if `signature` is valid for "bb84-qpt-withdraw-v1" || message under the 1,024-byte prepared key. */
export function verifyPrepared(preparedKey, signature, message) {
  if (!x) throw new Error("Falcon verifier not loaded");
  const put = (bytes) => {
    const ptr = x.alloc(bytes.length);
    new Uint8Array(x.memory.buffer, ptr, bytes.length).set(bytes);
    return [ptr, bytes.length];
  };
  const args = [put(preparedKey), put(signature), put(message)];
  const ok = x.verify(...args.flat()) === 1;
  for (const [ptr, len] of args) x.dealloc(ptr, len);
  return ok;
}
