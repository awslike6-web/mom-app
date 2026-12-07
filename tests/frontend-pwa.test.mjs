import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.subarray(0, 8).equals(PNG_SIG), true, `${filePath} must have PNG signature`);
  assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

test("manifest.webmanifest and generated icons meet PWA requirements", () => {
  const manifestPath = path.join(ROOT_DIR, "manifest.webmanifest");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert.ok(manifest.name);
  assert.ok(manifest.short_name);
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.display, "standalone");

  const icons = manifest.icons || [];
  assert.ok(icons.some((i) => i.sizes === "192x192" && i.type === "image/png"));
  assert.ok(icons.some((i) => i.sizes === "512x512" && i.type === "image/png" && i.purpose === "any"));
  assert.ok(icons.some((i) => i.sizes === "512x512" && i.type === "image/png" && i.purpose === "maskable"));

  for (const icon of icons) {
    const abs = path.resolve(ROOT_DIR, icon.src);
    assert.equal(fs.existsSync(abs), true, `Missing icon ${icon.src}`);
    if (icon.type === "image/png") {
      const [w, h] = icon.sizes.split("x").map(Number);
      const dims = readPngDimensions(abs);
      assert.deepEqual(dims, { width: w, height: h });
    }
  }

  const appleDims = readPngDimensions(path.join(ROOT_DIR, "icons", "apple-touch-icon.png"));
  assert.deepEqual(appleDims, { width: 180, height: 180 });
});

test("index.html includes manifest, apple-touch-icon, and strict CSP allowing *.workers.dev", () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
  assert.match(html, /rel="manifest"\s+href="\.\/manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon"\s+href="\.\/icons\/apple-touch-icon\.png"/);

  const cspMatch = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  assert.ok(cspMatch, "CSP meta tag must exist");
  const csp = cspMatch[1];

  assert.equal(/unsafe-inline/i.test(csp), false, "CSP must not allow unsafe-inline");
  assert.equal(/(?:^|\s)\*(?:;|\s|$)/.test(csp), false, "CSP must not have bare wildcard *");
  assert.match(csp, /connect-src[^;]*https:\/\/\*\.workers\.dev/);
});
