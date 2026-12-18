import { Readable } from "stream";
// Adapts the Vercel-style handlers in /api (req, res) to Netlify Functions (event -> response).
export const wrap = (fn) => async (event) => {
  const headers = Object.fromEntries(Object.entries(event.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const rawBuf = event.body ? Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8") : Buffer.alloc(0);
  const req = new Readable({ read() {} });
  req.push(rawBuf.length ? rawBuf : null); if (rawBuf.length) req.push(null); // lets webhook.js read the raw body as a stream
  req.method = event.httpMethod; req.headers = headers; req.query = event.queryStringParameters || {}; req.url = event.path;
  req.body = undefined;
  if (rawBuf.length && (headers["content-type"] || "").includes("application/json")) { try { req.body = JSON.parse(rawBuf.toString("utf8")); } catch { req.body = {}; } }

  return new Promise((resolve) => {
    const out = { statusCode: 200, headers: {}, body: "", isBase64Encoded: false };
    const done = () => resolve(out);
    const res = {
      status(c) { out.statusCode = c; return res; },
      setHeader(k, v) { out.headers[k] = String(v); return res; },
      json(o) { out.headers["Content-Type"] = "application/json"; out.body = JSON.stringify(o); done(); },
      send(b) { if (Buffer.isBuffer(b)) { out.body = b.toString("base64"); out.isBase64Encoded = true; } else out.body = typeof b === "string" ? b : JSON.stringify(b); done(); },
      end(b) { if (b) out.body = String(b); done(); },
    };
    Promise.resolve(fn(req, res)).then(() => setTimeout(done, 0)).catch((e) => { console.error(e); out.statusCode = 500; out.headers["Content-Type"] = "application/json"; out.body = JSON.stringify({ error: "Server error" }); done(); });
  });
};
