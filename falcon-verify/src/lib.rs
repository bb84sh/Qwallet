//! qpt's blueshift verify (programs/qpt/src/falcon.rs) for the qwallet relayer, so it can reject a bad
//! Falcon signature before spending anything. Same crate and version as the mainnet program.
//!
//! JS writes inputs into memory from `alloc` and calls `verify(key, key_len, sig, sig_len, msg, msg_len)`:
//! 1 if the signature is valid for WITHDRAW_DOMAIN || msg under the prepared key, 0 otherwise.

use solana_falcon512::{Falcon512PreparedPubkey, Falcon512Signature};

/// Must match qpt::WITHDRAW_DOMAIN: the blueshift build verifies domain || message.
const WITHDRAW_DOMAIN: &[u8] = b"bb84-qpt-withdraw-v1";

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
pub unsafe extern "C" fn verify(key: *const u8, key_len: usize, sig: *const u8, sig_len: usize, msg: *const u8, msg_len: usize) -> i32 {
    let key = unsafe { core::slice::from_raw_parts(key, key_len) };
    let sig = unsafe { core::slice::from_raw_parts(sig, sig_len) };
    let msg = unsafe { core::slice::from_raw_parts(msg, msg_len) };
    let (Ok(key), Ok(sig)) = (Falcon512PreparedPubkey::try_from(key), Falcon512Signature::try_from(sig)) else {
        return 0;
    };
    sig.verify_with_prepared(&[WITHDRAW_DOMAIN, msg].concat(), &key) as i32
}
