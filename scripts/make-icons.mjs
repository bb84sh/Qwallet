// Resizes bb84-logo.png into the extension's icons (16-128 px) with Chromium's canvas (no image libs needed).
// Halves the image step by step for clean downscaling.
import { chromium } from "playwright";
import { readFileSync, writeFileSync } from "node:fs";
const root = new URL("..", import.meta.url).pathname;
const src = `data:image/png;base64,${readFileSync(`${root}bb84-logo.png`).toString("base64")}`;
const browser = await chromium.launch();
const page = await browser.newPage();
const out = await page.evaluate(async ({ src, sizes }) => {
  const img = new Image();
  img.src = src;
  await img.decode();
  const result = {};
  for (const size of sizes) {
    let canvas = document.createElement("canvas");
    canvas.width = img.width; canvas.height = img.height;
    canvas.getContext("2d").drawImage(img, 0, 0);
    while (canvas.width / 2 >= size) {
      const next = document.createElement("canvas");
      next.width = Math.round(canvas.width / 2); next.height = Math.round(canvas.height / 2);
      const ctx = next.getContext("2d"); ctx.imageSmoothingQuality = "high";
      ctx.drawImage(canvas, 0, 0, next.width, next.height);
      canvas = next;
    }
    const final = document.createElement("canvas");
    final.width = size; final.height = size;
    const ctx = final.getContext("2d"); ctx.imageSmoothingQuality = "high";
    ctx.drawImage(canvas, 0, 0, size, size);
    result[size] = final.toDataURL("image/png").split(",")[1];
  }
  return result;
}, { src, sizes: [16, 32, 48, 96, 128] });
for (const [size, b64] of Object.entries(out)) writeFileSync(`${root}extension/static/icons/icon-${size}.png`, Buffer.from(b64, "base64"));
await browser.close();
console.log("icons:", Object.keys(out).map((s) => `${s}px`).join(", "));
