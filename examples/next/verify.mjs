import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
const base = "http://127.0.0.1:4312";
const browser = await chromium.launch({channel:"chromium",args:["--enable-unsafe-webgpu","--use-angle=swiftshader","--enable-unsafe-swiftshader","--use-vulkan=swiftshader","--enable-features=Vulkan"]});
try {
  for (const route of ["/equipment","/live-equipment"]) {
    const fetchId = async () => {
      const http = await fetch(base+route);
      assert.equal(http.status,200);
      const html = await http.text();
      assert.match(html,/View specification/);
      assert.match(html,/preview/i);
      return html.match(/<output data-request(?:="[^"]*")?>([a-f0-9-]+)<\/output>/)?.[1];
    };
    const [a,b] = await Promise.all([fetchId(),fetchId()]);
    assert.ok(a && b && a!==b);
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror",e=>errors.push(String(e)));
    await page.goto(base+route);
    await page.locator('[data-veytraxa-status="ready"]').waitFor({timeout:15000});
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({route,perRequest:true,serverPreview:true,hydrated:true}));
    await page.close();
  }
} finally { await browser.close(); }
