import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve(process.env.PLAYWRIGHT_ROOT || process.cwd(), "package.json"));
const { chromium } = require("@playwright/test");
const browser = await chromium.launch({
  channel: "chromium",
  args: ["--enable-unsafe-webgpu", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
    "--use-vulkan=swiftshader", "--enable-features=Vulkan"],
});
const targets = [
  ["standalone", 4301, "/", "#status", "Ready"],
  ["react", 4302, "/", '[data-status="ready"]', ""],
  ["next", 4304, "/", '[data-veytraxa-status="ready"]', ""],
  ["three-standard", 4303, "/compare.html?mode=standard", "#status", "Ready"],
  ["three-optimized", 4303, "/compare.html?mode=optimized", "#status", "Ready"],
  ["three-companion", 4303, "/compare.html?mode=companion", "#status", "Ready"],
];
const pixelHashes = new Set();

try {
  console.log(JSON.stringify({ kind: "environment", browser: browser.version(),
    GPU: "SwiftShader requested",
    repetitions: 3, note: "Browser resource accounting. Timings are local engineering observations." }));
  for (let repetition = 0; repetition < 3; repetition++) {
    // Rotate order to avoid repeating the same position throughout the run.
    const order = targets.slice(repetition).concat(targets.slice(0, repetition));
    for (const [mode, port, path, selector, text] of order) {
      const page = await browser.newPage();
      try {
        await page.goto(`http://127.0.0.1:${port}${path}`);
        await page.waitForFunction(([selector, text]) => {
          const element = document.querySelector(selector);
          return element && (!text || element.textContent === text);
        }, [selector, text], { timeout: 15000 });
        const metrics = await page.evaluate(async () => {
          const readyObservedMs = performance.now();
          const frames = [];
          await new Promise((ok) => {
            let last;
            function frame(now) {
              if (last !== undefined) frames.push(now - last);
              last = now;
              globalThis.compare?.draw();
              if (frames.length === 30) ok();
              else requestAnimationFrame(frame);
            }
            requestAnimationFrame(frame);
          });
          const resources = performance.getEntriesByType("resource").map((entry) => ({
            path: new URL(entry.name).pathname,
            transfer: entry.transferSize, encoded: entry.encodedBodySize,
          }));
          const executableBytes = resources.filter((item) => /\.(?:m?js|wgsl|wasm)$/.test(item.path))
            .reduce((sum, item) => sum + item.encoded, 0);
          const dataBytes = resources.filter((item) => /\.(?:vxb|bin|json)$/.test(item.path))
            .reduce((sum, item) => sum + item.encoded, 0);
          const parity = globalThis.compare ? await globalThis.compare.readPixelHash() : undefined;
          return { readyObservedMs, executableBytes, dataBytes, parity, frames, resources,
            engineSetupSubmitMs: globalThis.compare?.engineSetupSubmitMs,
            points: globalThis.compare?.count ?? globalThis.viewer?.stats().pointsLoaded,
            updateSubmitMs: globalThis.compare?.update() };
        });
        if (mode.startsWith("three-")) {
          assert.equal(metrics.points, 4101);
          pixelHashes.add(metrics.parity);
        }
        console.log(JSON.stringify({ kind: "observation", repetition, mode, ...metrics }));
      } catch (error) {
        console.log(JSON.stringify({ kind: "failure", repetition, mode, error: String(error) }));
        process.exitCode = 1;
      } finally { await page.close(); }
    }
  }
  assert.equal(pixelHashes.size, 1, "The same Three drawing must match in every observation");
} finally { await browser.close(); }
