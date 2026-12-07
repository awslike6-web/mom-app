import { analyzeCaptureInput } from "./analyzer.js";
import {
  ValidationError,
  createEnglishItems,
  fetchConfig,
  fetchEnglishItems,
  updateEnglishReview,
} from "./notion.js";
import {
  ALLOWED_METHODS,
  buildCorsHeaders,
  constantTimeEqual,
  isOriginAllowed,
  jsonResponse,
} from "./security.js";

function matchRoute(pathname) {
  if (pathname === "/api/config") return { route: "config" };
  if (pathname === "/api/english/items") return { route: "english-items" };
  if (pathname === "/api/english/analyze") return { route: "english-analyze" };
  const itemMatch = pathname.match(/^\/api\/english\/items\/([^/]+)$/);
  if (itemMatch) {
    return { route: "english-item-patch", id: decodeURIComponent(itemMatch[1]) };
  }
  return null;
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    throw new ValidationError(400, "Invalid JSON body");
  }
}

function hasRequiredSecrets(route, env) {
  if (route === "config") {
    return Boolean(env.NOTION_TOKEN && env.NOTION_CONFIG_DB_ID);
  }
  if (route === "english-items" || route === "english-item-patch") {
    return Boolean(env.NOTION_TOKEN && env.NOTION_ENGLISH_DB_ID);
  }
  if (route === "english-analyze") {
    return Boolean(env.LLM_API_KEY);
  }
  return false;
}

/**
 * Creates the Cloudflare Worker fetch handler with an injectable fetch implementation for testing.
 */
export function createWorkerHandler(fetchImpl = fetch) {
  return async function handleRequest(request, env = {}) {
    const origin = request.headers.get("Origin");
    const method = request.method.toUpperCase();
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    // 1) Origin Allowlist check (deny unknown browser origins immediately)
    if (origin && !isOriginAllowed(origin, env)) {
      return jsonResponse({ error: "Origin not allowed" }, 403, null, env);
    }

    // 2) Method Allowlist check
    if (!ALLOWED_METHODS.has(method)) {
      return jsonResponse({ error: "Method not allowed" }, 405, origin, env);
    }

    // 3) Route matching
    const matched = matchRoute(pathname);
    if (!matched) {
      return jsonResponse({ error: "Not found" }, 404, origin, env);
    }

    // 4) CORS Preflight (must succeed before custom header auth check)
    if (method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(origin, env),
      });
    }

    // 5) Route + Method validation
    const isValidMethodForRoute =
      (matched.route === "config" && method === "GET") ||
      (matched.route === "english-items" && (method === "GET" || method === "POST")) ||
      (matched.route === "english-analyze" && method === "POST") ||
      (matched.route === "english-item-patch" && method === "PATCH");

    if (!isValidMethodForRoute) {
      return jsonResponse({ error: "Method not allowed for this route" }, 405, origin, env);
    }

    // 6) Family Key authentication
    const expectedKey = typeof env.FAMILY_ACCESS_KEY === "string" ? env.FAMILY_ACCESS_KEY : "";
    if (!expectedKey) {
      return jsonResponse({ error: "Server configuration error" }, 500, origin, env);
    }
    const providedKey = request.headers.get("X-Family-Key") || "";
    if (!constantTimeEqual(providedKey, expectedKey)) {
      return jsonResponse({ error: "Unauthorized" }, 401, origin, env);
    }

    // 7) Route-specific secrets check (never expose secret names)
    if (!hasRequiredSecrets(matched.route, env)) {
      return jsonResponse({ error: "Server configuration error" }, 500, origin, env);
    }

    try {
      if (matched.route === "config") {
        const config = await fetchConfig(env, fetchImpl);
        return jsonResponse({ config }, 200, origin, env);
      }

      if (matched.route === "english-items" && method === "GET") {
        const items = await fetchEnglishItems(env, fetchImpl);
        return jsonResponse({ items }, 200, origin, env);
      }

      if (matched.route === "english-items" && method === "POST") {
        const body = await readJsonBody(request);
        const payload = Array.isArray(body) ? body : body?.items ?? body;
        const result = await createEnglishItems(env, payload, fetchImpl);
        return jsonResponse(result, result.createdCount > 0 ? 201 : 200, origin, env);
      }

      if (matched.route === "english-analyze") {
        const body = await readJsonBody(request);
        const result = await analyzeCaptureInput(env, body, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "english-item-patch") {
        const body = await readJsonBody(request);
        const result = await updateEnglishReview(env, matched.id, body, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      return jsonResponse({ error: "Not found" }, 404, origin, env);
    } catch (err) {
      if (err instanceof ValidationError) {
        return jsonResponse({ error: err.message }, err.status, origin, env);
      }
      return jsonResponse({ error: "Upstream service unavailable" }, 502, origin, env);
    }
  };
}

export default {
  fetch: createWorkerHandler(),
};
