import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number.parseInt(process.argv[2] || "4173", 10) || 4173;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function sendStatus(res, code, text) {
  res.writeHead(code, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(text);
}

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return sendStatus(res, 405, "Method Not Allowed");
  }

  let pathname;
  try {
    const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return sendStatus(res, 400, "Bad Request");
  }

  if (pathname === "/") pathname = "/index.html";

  const segments = pathname.split("/").filter(Boolean);
  if (segments.some((seg) => seg.startsWith(".") || seg === "..")) {
    return sendStatus(res, 404, "Not Found");
  }

  const resolved = path.resolve(ROOT_DIR, ...segments);
  const rel = path.relative(ROOT_DIR, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return sendStatus(res, 404, "Not Found");
  }

  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      return sendStatus(res, 404, "Not Found");
    }
    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(resolved).pipe(res);
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`mom-app static server listening on http://127.0.0.1:${port}`);
});
