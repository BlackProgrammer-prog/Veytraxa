import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve(process.env.PLAYWRIGHT_ROOT || process.cwd(), "package.json"));
const { chromium } = require("@playwright/test");
const physical = process.env.VTX_PHYSICAL === "1";
const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chromium" }),
  args: physical ? ["--enable-gpu"] : ["--enable-unsafe-webgpu", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--use-vulkan=swiftshader", "--enable-features=Vulkan"],
});
const origin = (port) => `http://127.0.0.1:${port}`;
const targets = { standalone: [4301, "/"], react: [4302, "/"], three: [4303, "/"], next: [4304, "/"] };
let failed = 0;
try {
  console.log(JSON.stringify({ kind: "browser", version: browser.version(), physicalRequested: physical }));
  for (const [name, [port, path]] of Object.entries(targets)) {
    if (process.env.VTX_TARGET && name !== process.env.VTX_TARGET) continue;
    const page = await browser.newPage();
    const errors = [];
    const traffic = [];
    const warnings = [];
    page.on("console", (msg) => { if (["error", "warning"].includes(msg.type())) warnings.push(msg.text()); });
    page.setDefaultTimeout(15000);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (req) => traffic.push(new URL(req.url()).pathname));
    try {
      await page.goto(origin(port) + path);
      if (name === "standalone") {
        await page.getByText("Ready", { exact: true }).waitFor();
        await page.locator("#extend").click();
        await page.getByText("Loaded 4101", { exact: true }).waitFor();
        await page.locator("#move").click();
        await page.getByText("Updated", { exact: true }).waitFor();
        await page.locator('#animate').click();
        await page.locator('#animation[data-tick="60"]').waitFor();
        const stats = await page.evaluate(() => viewer.stats());
        assert.equal(stats.pointsLoaded, 4101);
        assert.equal(stats.drawCalls, 3);
        await page.goto(origin(port) + "/native-lifecycle.html");
        await page.getByText("Lifecycle passed", { exact: true }).waitFor();
      } else if (name === "react") {
        await page.waitForFunction(() => document.querySelectorAll('[data-status="ready"]').length === 2);
        await page.getByRole("button", { name: "Move point" }).first().click();
        await page.getByText("Updated First", { exact: true }).waitFor();
        for (let i = 0; i < 3; i++) {
          await page.locator("#toggle").click();
          await page.waitForFunction(() => document.querySelectorAll('[data-status="ready"]').length === 1);
          await page.locator("#toggle").click();
          await page.waitForFunction(() => document.querySelectorAll('[data-status="ready"]').length === 2);
        }
      } else if (name === "three") {
        await page.getByText("Points: 4096", { exact: true }).waitFor();
        await page.locator("#extend").click();
        await page.getByText("Points: 4101", { exact: true }).waitFor();
        await page.locator("#move").click();
        await page.getByText("Updated", { exact: true }).waitFor();
        const scene = await page.evaluate(() => ({
          count: host.cloud.object.geometry.drawRange.count,
          calls: host.renderer.info.render.calls,
          moved: host.cloud.object.geometry.attributes.position.getX(0),
        }));
        assert.equal(scene.count, 4101);
        assert.ok(scene.calls > 0 && Math.abs(scene.moved - 0.15) < 1e-6);
        assert.ok(traffic.every((url) => !/\.wgsl|data-labels/.test(url)));
        assert.ok(!traffic.some((url) => url.endsWith(".wasm")));
        await page.getByRole("button", { name: "Rust orbit", exact: true }).click();
        await page.getByText("Rust orbit applied").waitFor();
        assert.equal(traffic.filter((url) => url.endsWith(".wasm")).length, 1);
        assert.ok(traffic.includes("/wasm/animation_base.wasm"));
        await page.getByRole("button", { name: "Rust baked orbit" }).click();
        await page.getByText("Rust baked orbit applied").waitFor();
        assert.ok(traffic.includes("/wasm/animation_extra.wasm"));
        await page.goto(origin(port) + "/webgpu.html");
        await page.locator('#status[data-backend="webgpu"]').waitFor();
        await page.getByText("Points: 4096", { exact: true }).waitFor();
      } else {
        const ssr = await (await fetch(origin(port))).text();
        assert.match(ssr, /Veytraxa SDK examples/);
        assert.match(ssr, /Graphics preview/);
        await page.locator('[data-veytraxa-status="ready"]').waitFor();
        await page.getByRole("button", { name: "Play timeline" }).click();
        await page.locator('canvas[data-tick="60"]').waitFor();
        await page.getByRole("link", { name: "Catalog" }).click();
        await page.getByRole("heading", { name: "Catalog" }).waitFor();
        const priorAssets = traffic.filter((x) => x.endsWith("/data.json")).length;
        await page.getByText("Open optional graphics").click();
        await page.getByRole("button", { name: "Load graphics" }).click();
        await page.locator('[data-veytraxa-status="ready"]').waitFor();
        assert.ok(traffic.filter((x) => x.endsWith("/data.json")).length > priorAssets);
        await page.getByRole("link", { name: "Dashboard" }).click();
        await page.getByText("Points: 4096", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Load and move point" }).click();
        await page.getByText("Updated: 4101", { exact: true }).waitFor();
        await page.getByRole("link", { name: "Home" }).click();
        await page.locator('[data-veytraxa-status="ready"]').waitFor();
      }
      const adapter = await page.evaluate(async () => {
        const a = await navigator.gpu?.requestAdapter();
        return a ? { vendor: a.info.vendor, architecture: a.info.architecture,
          device: a.info.device, fallback: a.info.isFallbackAdapter } : null;
      });
      if (physical) assert.equal(adapter?.vendor?.toLowerCase(), "intel", "Native Intel WebGPU adapter required");
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ kind: "pass", name, adapter, traffic }));
    } catch (error) {
      failed++;
      console.log(JSON.stringify({ kind: "fail", name, error: String(error), body: await page.locator("body").innerText().catch(() => ""), traffic, errors, warnings }));
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
if (failed) process.exitCode = 1;
