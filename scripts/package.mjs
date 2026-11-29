// Builds the release extension and packages it for download: downloads/QWallet-by-BB84-<version>.zip (+ .sha256).
// The zip holds one folder, QWallet-by-BB84/, with manifest.json, INSTALL.txt and licenses/ at its top.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
execFileSync("node", [`${root}scripts/build-extension.mjs`], { stdio: "inherit" });
const { version } = JSON.parse(readFileSync(`${root}extension/dist/manifest.json`, "utf8"));
mkdirSync(`${root}downloads`, { recursive: true });
const zip = `${root}downloads/QWallet-by-BB84-${version}.zip`;
execFileSync("python3", ["-I", "-c", `
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for d, _, files in os.walk(src):
        for f in sorted(files):
            full = os.path.join(d, f)
            z.write(full, os.path.join("QWallet-by-BB84", os.path.relpath(full, src)))
`, `${root}extension/dist`, zip]);
const sha = createHash("sha256").update(readFileSync(zip)).digest("hex");
writeFileSync(`${zip}.sha256`, `${sha}  downloads/QWallet-by-BB84-${version}.zip\n`);
console.log(`packaged downloads/QWallet-by-BB84-${version}.zip\nsha256 ${sha}`);
