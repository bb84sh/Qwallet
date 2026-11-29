// Copies the publishable QWallet source into a separate folder for the public GitHub repo (bb84sh/Qwallet).
// Only the allowlist below is copied: never keys/, export/, logs/, downloads/, builds or node_modules.
// Docs for the public repo come from public/ (README.md, LICENSE, docs/...).
//   node scripts/export-public.mjs /root/qsolana/qwallet-public
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const dest = process.argv[2];
if (!dest) throw new Error("usage: node scripts/export-public.mjs <destination folder>");

const ALLOW = [
  "package.json", "package-lock.json", "bb84-logo.png",
  "lib", "relayer", "deploy", "falcon-verify", "wasm-signer",
  "extension/src", "extension/static",
  "scripts/build-wasm.sh", "scripts/build-extension.mjs", "scripts/package.mjs", "scripts/build-dapp.mjs", "scripts/make-icons.mjs",
  "scripts/fetch-programs.sh", "scripts/localnet.sh", "scripts/setup-local.mjs", "scripts/setup-mainnet.mjs", "scripts/record-receipt.mjs",
  "scripts/export-public.mjs",
  "test",
];
const SKIP = [/(^|\/)node_modules(\/|$)/, /(^|\/)dist(-dev)?(\/|$)/, /(^|\/)target(\/|$)/, /\.wasm$/, /(^|\/)\.debug-/, /(^|\/)keys(\/|$)/];

// Keep dest/.git (the published history) and replace everything else.
mkdirSync(dest, { recursive: true });
for (const name of readdirSync(dest)) if (name !== ".git") rmSync(join(dest, name), { recursive: true, force: true });
let files = 0;
const copy = (rel) => {
  const src = join(root, rel);
  if (!existsSync(src)) throw new Error(`missing ${rel}`);
  if (statSync(src).isDirectory()) { for (const n of readdirSync(src)) copy(join(rel, n)); return; }
  if (SKIP.some((re) => re.test(rel))) return;
  mkdirSync(join(dest, rel, ".."), { recursive: true });
  cpSync(src, join(dest, rel));
  files++;
};
for (const rel of ALLOW) copy(rel);
cpSync(join(root, "public"), dest, { recursive: true }); // README.md, LICENSE, .gitignore, docs/
console.log(`exported ${files} source files + public/ docs to ${relative(process.cwd(), dest) || dest}`);
