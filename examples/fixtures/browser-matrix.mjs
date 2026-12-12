import assert from "node:assert/strict";
import { chromium, firefox, webkit, devices } from "@playwright/test";

const chromiumFlags = ["--enable-unsafe-webgpu","--use-angle=swiftshader","--enable-unsafe-swiftshader","--use-vulkan=swiftshader","--enable-features=Vulkan"];
const cases = [
  ["Chromium WebGPU shared device",chromium,{...(process.env.VTX_CHROME ? {executablePath:process.env.VTX_CHROME} : {channel:"chromium"}),args:process.env.VTX_CHROME ? ["--enable-gpu"] : chromiumFlags},{}, "?shared&requireDraw"],
  ["Chromium Android emulation",chromium,{...(process.env.VTX_CHROME ? {executablePath:process.env.VTX_CHROME} : {channel:"chromium"}),args:process.env.VTX_CHROME ? ["--enable-gpu"] : chromiumFlags},devices["Pixel 7"], "?requireDraw"],
  ["Firefox engine",firefox,{}, {}, ""],
  ["WebKit desktop",webkit,{}, {}, ""],
  ["WebKit iPhone emulation",webkit,{},devices["iPhone 13"], ""],
];
let fail = 0;
for (const [name,runner,launch,device,query] of cases) {
  let browser;
  try {
    if (process.env.VTX_CASE && !name.includes(process.env.VTX_CASE)) continue;
    browser = await runner.launch(launch);
    const page = await browser.newPage(device);
    const errors = [];
    page.on("pageerror",error=>errors.push(String(error)));
    await page.goto("http://127.0.0.1:4311/"+query);
    try {
      await page.waitForFunction(()=>document.querySelector("#result").textContent.length > 0,null,{timeout:15000});
    } catch (error) {
      throw new Error(String(error)+"; "+errors.join(" / "));
    }
    const result = JSON.parse(await page.locator("#result").textContent());
    assert.match(result.asset,/skin and morph/);
    if (!query.includes("shared")) assert.equal(await page.locator("#fallback").isVisible(),true);
    if (query.includes("shared")) assert.equal(result.shared,true);
    console.log(JSON.stringify({name,browser:browser.version(),result, status:"PASS"}));
  } catch (error) {
    fail++;
    console.log(JSON.stringify({name,status:"FAIL",reason:String(error)}));
  } finally { await browser?.close(); }
}
if(fail) process.exitCode = 1;
