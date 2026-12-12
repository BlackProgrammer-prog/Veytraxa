import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";

const root = resolve(process.env.PUBLIC_DIR || "public");
const mime = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".wgsl": "text/wgsl", ".wasm": "application/wasm", ".vxb": "application/octet-stream" };
const port = Number(process.env.PORT || 4300);
createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, "http://localhost");
    const file = resolve(root, "." + (pathname.endsWith("/") ? pathname + "index.html" : pathname));
    if (!file.startsWith(root + sep)) return res.writeHead(403).end();
    const contents = await readFile(file);
    res.writeHead(200, {
      "Content-Type": mime[extname(file)] || "application/octet-stream",
      "Content-Length": contents.length,
      "Cache-Control": /[0-9a-f]{64}\./.test(file) ? "public, max-age=31536000, immutable" : "no-cache",
    }).end(contents);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, "127.0.0.1", () => console.log(`Listening on ${port}`));
