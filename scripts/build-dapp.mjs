// Bundles the test dApp into test/dapp/dist (served by the relayer at /dapp/).
import { build } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";
const root = new URL("..", import.meta.url).pathname;
mkdirSync(`${root}test/dapp/dist`, { recursive: true });
await build({ entryPoints: [`${root}test/dapp/src/main.js`], outfile: `${root}test/dapp/dist/main.js`, bundle: true, format: "esm",
  platform: "browser", target: "chrome120", logLevel: "warning", define: { "process.env.NODE_ENV": '"production"' } });
cpSync(`${root}test/dapp/index.html`, `${root}test/dapp/dist/index.html`);
console.log("test dApp built: test/dapp/dist");
