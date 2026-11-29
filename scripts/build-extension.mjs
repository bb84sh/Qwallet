// Bundles the extension into extension/dist (load it unpacked from there).
//   --dev   dev build into extension/dist-dev: adds the local test validator (and makes it the default)
// Also writes licenses/THIRD-PARTY.txt: every npm package that ends up in the bundles (from esbuild's metafile),
// with its version, license and license text, plus the Rust crates compiled into falcon512.wasm.
import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const ext = `${root}extension`;
const DEV = process.argv.includes("--dev");
const out = `${ext}/${DEV ? "dist-dev" : "dist"}`;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const common = { bundle: true, metafile: true, platform: "browser", target: "chrome120", logLevel: "warning", loader: { ".png": "dataurl" },
  define: { "process.env.NODE_ENV": '"production"', __QW_DEV__: String(DEV) } };
const metas = [];
metas.push((await build({ ...common, entryPoints: [`${ext}/src/background.js`], outfile: `${out}/background.js`, format: "esm" })).metafile);
for (const name of ["inject", "content"]) metas.push((await build({ ...common, entryPoints: [`${ext}/src/${name}.js`], outfile: `${out}/${name}.js`, format: "iife" })).metafile);
for (const name of ["popup", "approve"]) metas.push((await build({ ...common, entryPoints: [`${ext}/src/${name}.js`], outfile: `${out}/${name}.js`, format: "esm" })).metafile);
cpSync(`${ext}/static`, out, { recursive: true });
cpSync(`${root}wasm/falcon512.wasm`, `${out}/falcon512.wasm`);

// ---- third-party notices ----
const pkgDirs = new Set();
for (const m of metas) for (const input of Object.keys(m.inputs)) {
  if (input.startsWith("(disabled):")) continue; // modules esbuild left out (browser field)
  const i = input.lastIndexOf("node_modules/");
  if (i < 0) continue;
  const rest = input.slice(i + "node_modules/".length).split("/");
  pkgDirs.add(join(root, input.slice(0, i), "node_modules", ...(rest[0].startsWith("@") ? rest.slice(0, 2) : rest.slice(0, 1))));
}
const licenseText = (dir) => {
  const f = readdirSync(dir).find((n) => /^(licen[cs]e|copying)(\.|$)/i.test(n));
  return f ? readFileSync(join(dir, f), "utf8").trim() : null;
};
const pkgs = [...pkgDirs].map((dir) => {
  const p = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const text = licenseText(dir);
  const declared = typeof p.license === "string" ? p.license : p.license?.type;
  const license = declared ?? (/unlicense\.org/i.test(text ?? "") ? "Unlicense" : "see license text");
  return { name: p.name, version: p.version, license, text };
}).sort((a, b) => a.name.localeCompare(b.name));
const uniq = [...new Map(pkgs.map((p) => [`${p.name}@${p.version}`, p])).values()];
const crates = [
  { name: "falcon-rust", version: "0.3.1", license: "MIT", note: "Falcon-512 key generation and signing (falcon512.wasm)" },
];
const lines = [
  "QWallet by BB84: third-party software",
  "",
  "QWallet is by BB84 (https://www.bb84.sh). It includes the open-source software below, each under its own license.",
  "The fonts (Geist, JetBrains Mono) are under the SIL Open Font License 1.1: see Geist-OFL.txt and JetBrains-Mono-OFL.txt.",
  "The Solana logo is a trademark of the Solana Foundation, shown only to identify SOL.",
  "",
  "== Rust crates compiled into falcon512.wasm ==",
  ...crates.map((c) => `${c.name} ${c.version} (${c.license}): ${c.note}`),
  "",
  `== npm packages bundled into the extension's scripts (${uniq.length}) ==`,
  ...uniq.map((p) => `${p.name} ${p.version} (${p.license})`),
  "",
  ...uniq.flatMap((p) => [`---------- ${p.name} ${p.version} (${p.license}) ----------`, p.text ?? "(no license file in the package; license as declared above)", ""]),
];
mkdirSync(`${out}/licenses`, { recursive: true });
writeFileSync(`${out}/licenses/THIRD-PARTY.txt`, lines.join("\n"));
writeFileSync(`${out}/licenses/credits.json`, JSON.stringify({ npm: uniq.map(({ name, version, license }) => ({ name, version, license })), crates }));
console.log(`extension built: extension/${DEV ? "dist-dev (dev: local validator included)" : "dist"} (${uniq.length} npm packages in licenses/THIRD-PARTY.txt)`);
