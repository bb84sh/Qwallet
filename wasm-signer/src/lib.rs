//! Falcon-512 for the bb84 wallet page: the same keygen and signing as `qpt-keys` (falcon-rust,
//! original Falcon-512, blueshift build of qpt), as plain wasm exports with no bindgen.
//!
//! JS writes inputs into memory from `alloc`, calls `keygen` / `sign`, then reads `out_ptr()`,
//! `out_len()`. Randomness for signing comes from the `env.random_fill` import.

use falcon_rust::falcon512;

/// Must match qpt::WITHDRAW_DOMAIN: the blueshift build signs domain || message.
const WITHDRAW_DOMAIN: &[u8] = b"bb84-qpt-withdraw-v1";

static mut OUT: Vec<u8> = Vec::new();

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    fn random_fill(ptr: *mut u8, len: usize);
}

#[unsafe(no_mangle)]
unsafe extern "Rust" fn __getrandom_v03_custom(dest: *mut u8, len: usize) -> Result<(), getrandom::Error> {
    unsafe { random_fill(dest, len) };
    Ok(())
}

fn set_out(bytes: Vec<u8>) {
    unsafe { OUT = bytes };
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    core::mem::forget(buf);
    ptr
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(unsafe { Vec::from_raw_parts(ptr, 0, len) });
}

#[unsafe(no_mangle)]
pub extern "C" fn out_ptr() -> *const u8 {
    unsafe { (*core::ptr::addr_of!(OUT)).as_ptr() }
}

#[unsafe(no_mangle)]
pub extern "C" fn out_len() -> usize {
    unsafe { (*core::ptr::addr_of!(OUT)).len() }
}

/// Key pair from a 32-byte seed. Output: signing key || verifying key (897 bytes).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn keygen(seed: *const u8) -> usize {
    let seed: [u8; 32] = unsafe { core::slice::from_raw_parts(seed, 32) }.try_into().unwrap();
    let (sk, pk) = falcon512::keygen(seed);
    let (sk, pk) = (sk.to_bytes(), pk.to_bytes());
    let sk_len = sk.len();
    set_out([sk, pk].concat());
    sk_len
}

/// Falcon signature over WITHDRAW_DOMAIN || message, as qpt-keys signs. Returns 0 on success.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sign(sk: *const u8, sk_len: usize, msg: *const u8, msg_len: usize) -> i32 {
    let sk = unsafe { core::slice::from_raw_parts(sk, sk_len) };
    let msg = unsafe { core::slice::from_raw_parts(msg, msg_len) };
    let Ok(sk) = falcon512::SecretKey::from_bytes(sk) else { return 1 };
    let mut sig = falcon512::sign(&[WITHDRAW_DOMAIN, msg].concat(), &sk).to_bytes();
    sig[0] = 0x39; // falcon-rust writes the padded header (0x59); the encoding is the compressed one
    set_out(sig);
    0
}
