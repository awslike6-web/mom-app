export const DEFAULT_DEV_ORIGINS = new Set([
  "http://localhost:4173",
  "http://127.0.0.1:4173",
  "http://localhost:8787",
  "http://127.0.0.1:8787",
]);

export const ALLOWED_METHODS = new Set(["GET", "POST", "PATCH", "DELETE", "OPTIONS"]);

const PAGE_ID_REGEX = /^[0-9a-fA-F-]{32,36}$/;
const YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ORIGIN_ONLY_REGEX = /^https?:\/\/[^/\s*]+$/;

/**
 * Parses comma-separated origin entries from env.ALLOWED_ORIGINS, keeping valid origin-only URLs.
 */
export function parseAllowedOrigins(env) {
  const raw = typeof env?.ALLOWED_ORIGINS === "string" ? env.ALLOWED_ORIGINS : "";
  const allowed = new Set();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed && ORIGIN_ONLY_REGEX.test(trimmed)) {
      allowed.add(trimmed);
    }
  }
  return allowed;
}

/**
 * Checks whether the request Origin header is permitted by dev defaults or env.ALLOWED_ORIGINS.
 */
export function isOriginAllowed(origin, env) {
  if (!origin) return false;
  if (DEFAULT_DEV_ORIGINS.has(origin)) return true;
  return parseAllowedOrigins(env).has(origin);
}

/**
 * Builds strict CORS response headers without wildcards or legacy cache-control headers.
 */
export function buildCorsHeaders(origin, env) {
  const headers = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Family-Key",
    "Access-Control-Max-Age": "86400",
  };
  if (origin && isOriginAllowed(origin, env)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

/**
 * Creates a JSON Response with Cache-Control: no-store and CORS headers.
 */
export function jsonResponse(data, status, origin, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...buildCorsHeaders(origin, env),
    },
  });
}

/**
 * Compares two strings in constant time over UTF-8 bytes to prevent timing leaks.
 */
export function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i += 1) {
    const byteA = i < bufA.length ? bufA[i] : 0;
    const byteB = i < bufB.length ? bufB[i] : 0;
    diff |= byteA ^ byteB;
  }
  return diff === 0;
}

/**
 * Returns the current date string in KST (Asia/Seoul) formatted as YYYY-MM-DD.
 */
export function getKstDateString(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const map = {};
  for (const part of parts) {
    map[part.type] = part.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

/**
 * Returns the current timestamp in KST (Asia/Seoul) formatted as YYYY-MM-DDTHH:mm:ss+09:00.
 */
export function getKstIsoString(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const map = {};
  for (const part of parts) {
    map[part.type] = part.value;
  }
  const hour = map.hour === "24" ? "00" : map.hour;
  return `${map.year}-${map.month}-${map.day}T${hour}:${map.minute}:${map.second}+09:00`;
}

/**
 * Strips hyphens and normalizes a Notion UUID/ID to lowercase.
 */
export function normalizeId(val) {
  return String(val || "").replace(/-/g, "").trim().toLowerCase();
}

/**
 * Validates a Notion page ID format (32 hex chars or 36-char UUID).
 */
export function isValidPageId(val) {
  return typeof val === "string" && PAGE_ID_REGEX.test(val.trim());
}

/**
 * Validates a YYYY-MM-DD date string including calendar validity.
 */
export function isValidYmd(val) {
  if (typeof val !== "string" || !YMD_REGEX.test(val.trim())) return false;
  const [y, m, d] = val.trim().split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Trims and caps string input to a safe maximum length.
 */
export function sanitizeText(val, maxLen = 1000) {
  if (val === null || val === undefined) return "";
  return String(val).trim().slice(0, maxLen);
}
