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
import {
  handleAddStockItem,
  handleDeleteStockItem,
  handlePatchStockItem,
  handleStockBriefing,
  handleStockExplain,
  handleStocksCheck,
  handleStocksOverview,
  handleStocksSearch,
} from "./stocks.js";
import {
  handleCreateFarmCrop,
  handleCreateFarmLog,
  handleDeleteFarmLog,
  handleFarmAiDiagnose,
  handleFarmAiGuide,
  handleFarmAiParse,
  handleFarmingBootstrap,
  handleGetFarmPhoto,
  handlePatchFarmCrop,
  handleUploadFarmPhoto,
} from "./farming.js";

function safeDecodeSegment(seg) {
  try {
    return decodeURIComponent(seg);
  } catch {
    return null;
  }
}

function matchRoute(pathname) {
  if (pathname === "/api/config") return { route: "config" };
  if (pathname === "/api/english/items") return { route: "english-items" };
  if (pathname === "/api/english/analyze") return { route: "english-analyze" };
  const itemMatch = pathname.match(/^\/api\/english\/items\/([^/]+)$/);
  if (itemMatch) {
    const id = safeDecodeSegment(itemMatch[1]);
    return id ? { route: "english-item-patch", id } : null;
  }
  if (pathname === "/api/stocks/overview") return { route: "stocks-overview" };
  if (pathname === "/api/stocks/search") return { route: "stocks-search" };
  if (pathname === "/api/stocks/check") return { route: "stocks-check" };
  if (pathname === "/api/stocks/items") return { route: "stocks-items" };
  if (pathname === "/api/stocks/briefing") return { route: "stocks-briefing" };
  if (pathname === "/api/stocks/explain") return { route: "stocks-explain" };
  const stockItemMatch = pathname.match(/^\/api\/stocks\/items\/([^/]+)$/);
  if (stockItemMatch) {
    const id = safeDecodeSegment(stockItemMatch[1]);
    return id ? { route: "stocks-item-id", id } : null;
  }
  if (pathname === "/api/farming/bootstrap") return { route: "farming-bootstrap" };
  if (pathname === "/api/farming/logs") return { route: "farming-logs" };
  const farmLogMatch = pathname.match(/^\/api\/farming\/logs\/([^/]+)$/);
  if (farmLogMatch) {
    const id = safeDecodeSegment(farmLogMatch[1]);
    return id ? { route: "farming-log-delete", id } : null;
  }
  if (pathname === "/api/farming/crops") return { route: "farming-crops" };
  const farmCropMatch = pathname.match(/^\/api\/farming\/crops\/([^/]+)$/);
  if (farmCropMatch) {
    const id = safeDecodeSegment(farmCropMatch[1]);
    return id ? { route: "farming-crop-patch", id } : null;
  }
  if (pathname === "/api/farming/photo") return { route: "farming-photo-upload" };
  const farmPhotoMatch = pathname.match(/^\/api\/farming\/photo\/(.+)$/);
  if (farmPhotoMatch) {
    const key = safeDecodeSegment(farmPhotoMatch[1]);
    return key ? { route: "farming-photo-get", key } : null;
  }
  if (pathname === "/api/farming/ai/parse") return { route: "farming-ai-parse" };
  if (pathname === "/api/farming/ai/diagnose") return { route: "farming-ai-diagnose" };
  if (pathname === "/api/farming/ai/guide") return { route: "farming-ai-guide" };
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
  if (route.startsWith("stocks-") || route.startsWith("farming-")) {
    return true;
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
      (matched.route === "english-item-patch" && method === "PATCH") ||
      (matched.route === "stocks-overview" && method === "GET") ||
      (matched.route === "stocks-search" && method === "GET") ||
      (matched.route === "stocks-check" && method === "POST") ||
      (matched.route === "stocks-items" && method === "POST") ||
      (matched.route === "stocks-briefing" && method === "POST") ||
      (matched.route === "stocks-explain" && method === "POST") ||
      (matched.route === "stocks-item-id" && (method === "PATCH" || method === "DELETE")) ||
      (matched.route === "farming-bootstrap" && method === "GET") ||
      (matched.route === "farming-logs" && method === "POST") ||
      (matched.route === "farming-log-delete" && method === "DELETE") ||
      (matched.route === "farming-crops" && method === "POST") ||
      (matched.route === "farming-crop-patch" && method === "PATCH") ||
      (matched.route === "farming-photo-upload" && method === "POST") ||
      (matched.route === "farming-photo-get" && method === "GET") ||
      (matched.route === "farming-ai-parse" && method === "POST") ||
      (matched.route === "farming-ai-diagnose" && method === "POST") ||
      (matched.route === "farming-ai-guide" && method === "POST");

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

      if (matched.route === "stocks-overview") {
        const result = await handleStocksOverview(env, url, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "stocks-search") {
        const result = await handleStocksSearch(url, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "stocks-check") {
        const body = await readJsonBody(request);
        const result = await handleStocksCheck(env, body, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "stocks-items") {
        const body = await readJsonBody(request);
        const result = await handleAddStockItem(env, body, fetchImpl);
        return jsonResponse(result.data, result.status, origin, env);
      }

      if (matched.route === "stocks-item-id" && method === "PATCH") {
        const body = await readJsonBody(request);
        const result = await handlePatchStockItem(env, matched.id, body, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "stocks-item-id" && method === "DELETE") {
        const result = await handleDeleteStockItem(env, matched.id, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "stocks-briefing") {
        const body = await readJsonBody(request);
        const result = await handleStockBriefing(env, body, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "stocks-explain") {
        const body = await readJsonBody(request);
        const result = await handleStockExplain(env, body, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "farming-bootstrap") {
        const result = await handleFarmingBootstrap(env, url, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "farming-logs") {
        const body = await readJsonBody(request);
        const result = await handleCreateFarmLog(env, body, fetchImpl);
        return jsonResponse(result.data, result.status, origin, env);
      }

      if (matched.route === "farming-log-delete") {
        const result = await handleDeleteFarmLog(env, matched.id, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "farming-crops") {
        const body = await readJsonBody(request);
        const result = await handleCreateFarmCrop(env, body, fetchImpl);
        return jsonResponse(result.data, result.status, origin, env);
      }

      if (matched.route === "farming-crop-patch") {
        const body = await readJsonBody(request);
        const result = await handlePatchFarmCrop(env, matched.id, body, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "farming-photo-upload") {
        const body = await readJsonBody(request);
        const result = await handleUploadFarmPhoto(env, body);
        return jsonResponse(result.data, result.status, origin, env);
      }

      if (matched.route === "farming-photo-get") {
        return await handleGetFarmPhoto(env, matched.key, origin);
      }

      if (matched.route === "farming-ai-parse") {
        const body = await readJsonBody(request);
        const result = await handleFarmAiParse(env, body, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "farming-ai-diagnose") {
        const body = await readJsonBody(request);
        const result = await handleFarmAiDiagnose(env, body, fetchImpl);
        return jsonResponse(result, 200, origin, env);
      }

      if (matched.route === "farming-ai-guide") {
        const body = await readJsonBody(request);
        const result = await handleFarmAiGuide(env, body, fetchImpl);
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
