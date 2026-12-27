// Local preview: serves public/ and runs the API against an in-memory store. `node test/dev-server.mjs`
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const data = new Map();
globalThis.__EUH_TEST_STORE__ = {
  async get(key, { type } = {}) { if (!data.has(key)) return null; const v = data.get(key).value; return type === "json" ? JSON.parse(v) : v; },
  async getWithMetadata(key) { return data.has(key) ? { data: data.get(key).value, metadata: data.get(key).metadata } : null; },
  async set(key, value, opts = {}) { data.set(key, { value, metadata: opts.metadata ?? {} }); },
  async setJSON(key, value) { data.set(key, { value: JSON.stringify(value), metadata: {} }); },
  async delete(key) { data.delete(key); },
  async list({ prefix }) { return { blobs: [...data.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
};
const { default: api } = await import("../netlify/functions/api.mjs");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const root = new URL("../public/", import.meta.url).pathname;

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname.startsWith("/api/")) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const out = await api(new Request(url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body }));
    res.writeHead(out.status, Object.fromEntries(out.headers));
    return res.end(Buffer.from(await out.arrayBuffer()));
  }
  try {
    const path = normalize(url.pathname === "/" ? "/index.html" : url.pathname);
    const file = await readFile(join(root, path));
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" });
    res.end(file);
  } catch { res.writeHead(404); res.end("Not found"); }
}).listen(process.env.PORT || 8787, () => console.log("http://localhost:" + (process.env.PORT || 8787)));
