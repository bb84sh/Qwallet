// Wallet actions as plain instructions for the quantum wallet (a PDA that signs only inside execute_pq).
// Anything that would normally need a second keypair (a new mint, a stake account) uses an address derived
// from the wallet with a seed (createAccountWithSeed), so the quantum wallet is the only signer.
import { PublicKey, StakeProgram, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";
import { TOKEN, ata, createAtaIdempotent } from "./tokens.js";

const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const w = (pubkey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey, isSigner = false) => ({ pubkey, isSigner, isWritable: false });

// ---- tokens ----
export const MINT_SIZE = 82;
export const mintSeed = (n) => `qm${n}`; // short: seeds are bytes in every transaction
export const mintAddress = (wallet, n, program = TOKEN) => PublicKey.createWithSeed(new PublicKey(wallet), mintSeed(n), program);

/** A new SPL mint at a seed address, mint authority = the quantum wallet, no freeze authority, then the initial supply to it. */
export async function createTokenIxs({ wallet, n, decimals, supply, rentLamports, program = TOKEN }) {
  const mint = await mintAddress(wallet, n, program);
  const init = Buffer.concat([Buffer.from([20, decimals]), wallet.toBuffer(), Buffer.from([0])]); // InitializeMint2, no freeze authority
  const ixs = [
    SystemProgram.createAccountWithSeed({ fromPubkey: wallet, newAccountPubkey: mint, basePubkey: wallet, seed: mintSeed(n), lamports: rentLamports, space: MINT_SIZE, programId: program }),
    new TransactionInstruction({ programId: program, keys: [w(mint)], data: init }),
  ];
  if (BigInt(supply) > 0n) ixs.push(createAtaIdempotent(wallet, wallet, mint, program), mintToIx({ mint, to: ata(wallet, mint, program), authority: wallet, amount: supply, program }));
  return { mint, ixs };
}
export const mintToIx = ({ mint, to, authority, amount, program = TOKEN }) =>
  new TransactionInstruction({ programId: program, data: Buffer.concat([Buffer.from([7]), u64(amount)]), keys: [w(mint), w(to), r(authority, true)] });
export const burnCheckedIx = ({ account, mint, owner, amount, decimals, program = TOKEN }) =>
  new TransactionInstruction({ programId: program, data: Buffer.concat([Buffer.from([15]), u64(amount), Buffer.from([decimals])]), keys: [w(account), w(mint), r(owner, true)] });
export const closeAccountIx = ({ account, destination, owner, program = TOKEN }) =>
  new TransactionInstruction({ programId: program, data: Buffer.from([9]), keys: [w(account), w(destination), r(owner, true)] });

// ---- native staking ----
export const stakeSeed = (n) => `qs${n}`;
export const stakeAddress = (wallet, n) => PublicKey.createWithSeed(new PublicKey(wallet), stakeSeed(n), StakeProgram.programId);

const RENT_SYSVAR = new PublicKey("SysvarRent111111111111111111111111111111111");
/**
 * Creates a stake account at a seed address and initializes it with InitializeChecked (staker and withdrawer =
 * the quantum wallet, no lockup). InitializeChecked names the authorities as accounts instead of 112 data bytes.
 */
export async function createStakeIxs({ wallet, n, lamports }) {
  const stake = await stakeAddress(wallet, n);
  const create = SystemProgram.createAccountWithSeed({ fromPubkey: wallet, newAccountPubkey: stake, basePubkey: wallet, seed: stakeSeed(n),
    lamports, space: StakeProgram.space, programId: StakeProgram.programId });
  const data = Buffer.alloc(4);
  data.writeUInt32LE(9); // InitializeChecked
  const init = new TransactionInstruction({ programId: StakeProgram.programId, data, keys: [w(stake), r(RENT_SYSVAR), r(wallet), r(wallet, true)] });
  return { stake, ixs: [create, init] };
}
export const delegateIxs = ({ stake, wallet, vote }) => StakeProgram.delegate({ stakePubkey: stake, authorizedPubkey: wallet, votePubkey: vote }).instructions;
export const deactivateIxs = ({ stake, wallet }) => StakeProgram.deactivate({ stakePubkey: stake, authorizedPubkey: wallet }).instructions;
export const withdrawStakeIxs = ({ stake, wallet, lamports }) => StakeProgram.withdraw({ stakePubkey: stake, authorizedPubkey: wallet, toPubkey: wallet, lamports }).instructions;
