// Local test server: serves the app and forwards /rest/v1/* to PostgREST,
// so the app talks to it exactly like it talks to Supabase.
//   PGRST=http://localhost:3001 node dev/server.mjs   →  http://localhost:8080
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "../..");
const PGRST = process.env.PGRST || "http://localhost:3001";
const PORT = +(process.env.PORT || 8080);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png",
  ".webmanifest": "application/manifest+json", ".json": "application/json", ".sql": "text/plain" };

http.createServer(async (req, res) => {
  if (req.url.startsWith("/rest/v1/")) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const r = await fetch(PGRST + req.url.slice(8), { method: req.method,
      headers: { "content-type": req.headers["content-type"] || "application/json" },
      body: req.method === "GET" ? undefined : Buffer.concat(chunks) }).catch(() => null);
    if (!r) { res.writeHead(502); return res.end(); }
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") || "application/json" });
    return res.end(Buffer.from(await r.arrayBuffer()));
  }
  let p = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
  if (p.endsWith("/")) p += "index.html";
  try {
    const body = await readFile(join(root, p));
    res.writeHead(200, { "content-type": types[extname(p)] || "application/octet-stream" });
    res.end(body);
  } catch { res.writeHead(404); res.end("not found"); }
}).listen(PORT, () => console.log(`Shivyspend dev server on http://localhost:${PORT} → ${PGRST}`));
