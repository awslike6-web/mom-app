import { CONFIG } from "./config.js";

export class ApiError extends Error {
  constructor(status, code, message = "") {
    super(message || code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

function statusToCode(status) {
  if (status === 401) return "unauthorized";
  if (status === 400) return "bad_request";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 503) return "service_unavailable";
  return "server";
}

/**
 * Translates ApiError or unexpected failures into warm, plain Korean messages.
 */
export function toFriendlyMessage(err) {
  const code = err?.code || "";
  if (code === "network") return "인터넷 연결이 약해요. 잠시 후 다시 눌러 주세요.";
  if (code === "timeout") return "시간이 오래 걸리고 있어요. 다시 한 번 눌러 주세요.";
  if (code === "unauthorized") return "연결이 끊겼어요. 가족에게 받은 링크로 다시 열어 주세요.";
  if (code === "bad_request") return "사진이나 글을 다시 확인해 주세요.";
  if (code === "service_unavailable") return "아직 준비 중인 기능이에요. 가족에게 연결 설정을 확인해 주세요.";
  if (code === "demo") return "체험 모드에서는 AI 분석을 쓸 수 없어요. '직접 입력'을 이용해 주세요.";
  return "잠시 문제가 생겼어요. 조금 뒤에 다시 해 주세요.";
}

/**
 * Creates a proxy API client communicating exclusively with mom-app-api.
 */
export function createApiClient({
  baseUrl = CONFIG.API_BASE_URL,
  getKey = () => "",
  fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = CONFIG.REQUEST_TIMEOUT_MS,
  now = () => Date.now(),
} = {}) {
  const cleanBase = String(baseUrl || "").trim().replace(/\/+$/, "");

  function isConfigured() {
    return Boolean(cleanBase && String(getKey() || "").trim());
  }

  async function request(path, { method = "GET", body, timeoutMs: customTimeout, signal: externalSignal } = {}) {
    if (!cleanBase) {
      throw new ApiError(0, "demo", "API_BASE_URL not configured");
    }

    const key = String(getKey() || "").trim();
    const upperMethod = method.toUpperCase();
    const url = upperMethod === "GET"
      ? `${cleanBase}${path}${path.includes("?") ? "&" : "?"}t=${now()}`
      : `${cleanBase}${path}`;

    const headers = {};
    if (key) headers["X-Family-Key"] = key;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const controller = new AbortController();
    const effectiveTimeout = customTimeout || timeoutMs;
    const timer = setTimeout(() => controller.abort("timeout"), effectiveTimeout);

    const onExternalAbort = () => controller.abort(externalSignal?.reason || "aborted");
    if (externalSignal) {
      if (externalSignal.aborted) onExternalAbort();
      else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    let res;
    try {
      res = await fetchImpl(url, {
        method: upperMethod,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) {
        if (externalSignal?.aborted) {
          throw new ApiError(0, "aborted", "Request cancelled");
        }
        throw new ApiError(0, "timeout", "Request timed out");
      }
      throw new ApiError(0, "network", err?.message || "Network error");
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }

    if (!res.ok) {
      throw new ApiError(res.status, statusToCode(res.status), `HTTP ${res.status}`);
    }

    return res.json();
  }

  async function requestBlob(path, { timeoutMs: customTimeout, signal: externalSignal } = {}) {
    if (!cleanBase) {
      throw new ApiError(0, "demo", "API_BASE_URL not configured");
    }

    const key = String(getKey() || "").trim();
    const url = `${cleanBase}${path}`;
    const headers = {};
    if (key) headers["X-Family-Key"] = key;

    const controller = new AbortController();
    const effectiveTimeout = customTimeout || timeoutMs;
    const timer = setTimeout(() => controller.abort("timeout"), effectiveTimeout);

    const onExternalAbort = () => controller.abort(externalSignal?.reason || "aborted");
    if (externalSignal) {
      if (externalSignal.aborted) onExternalAbort();
      else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    let res;
    try {
      res = await fetchImpl(url, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) {
        if (externalSignal?.aborted) {
          throw new ApiError(0, "aborted", "Request cancelled");
        }
        throw new ApiError(0, "timeout", "Request timed out");
      }
      throw new ApiError(0, "network", err?.message || "Network error");
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }

    if (!res.ok) {
      throw new ApiError(res.status, statusToCode(res.status), `HTTP ${res.status}`);
    }

    return res.blob();
  }

  return {
    isConfigured,
    request,
    requestBlob,
    async getConfig() {
      const data = await request("/api/config", { method: "GET" });
      return data?.config;
    },
    async getEnglishItems() {
      const data = await request("/api/english/items", { method: "GET" });
      return Array.isArray(data?.items) ? data.items : [];
    },
    async analyze(payload, { signal } = {}) {
      return request("/api/english/analyze", {
        method: "POST",
        body: payload,
        timeoutMs: CONFIG.ANALYZE_TIMEOUT_MS,
        signal,
      });
    },
    async saveEnglishItems(items) {
      return request("/api/english/items", {
        method: "POST",
        body: { items },
      });
    },
    async reviewEnglishItem(id, outcome, reviewedDate) {
      return request(`/api/english/items/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: { outcome, reviewedDate },
      });
    },
    async getStocksOverview(force = false) {
      const path = force ? "/api/stocks/overview?force=true" : "/api/stocks/overview";
      return request(path, { method: "GET" });
    },
    async searchStocks(query) {
      return request(`/api/stocks/search?q=${encodeURIComponent(query)}`, { method: "GET" });
    },
    async checkStock(payload, { signal } = {}) {
      return request("/api/stocks/check", {
        method: "POST",
        body: payload,
        timeoutMs: payload?.includeAi ? CONFIG.ANALYZE_TIMEOUT_MS : CONFIG.REQUEST_TIMEOUT_MS,
        signal,
      });
    },
    async addStockItem(payload) {
      return request("/api/stocks/items", {
        method: "POST",
        body: payload,
      });
    },
    async updateStockItem(id, payload) {
      return request(`/api/stocks/items/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: payload,
      });
    },
    async deleteStockItem(id) {
      return request(`/api/stocks/items/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },
    async getStockBriefing(id, forceRefresh = false, { signal } = {}) {
      return request("/api/stocks/briefing", {
        method: "POST",
        body: { id, forceRefresh },
        timeoutMs: CONFIG.ANALYZE_TIMEOUT_MS,
        signal,
      });
    },
    async explainStock(payload, { signal } = {}) {
      return request("/api/stocks/explain", {
        method: "POST",
        body: payload,
        timeoutMs: CONFIG.ANALYZE_TIMEOUT_MS,
        signal,
      });
    },
    async getFarmingBootstrap(cursor = "") {
      const path = cursor
        ? `/api/farming/bootstrap?cursor=${encodeURIComponent(cursor)}`
        : "/api/farming/bootstrap";
      return request(path, { method: "GET" });
    },
    async createFarmLog(payload) {
      return request("/api/farming/logs", {
        method: "POST",
        body: payload,
      });
    },
    async deleteFarmLog(id) {
      return request(`/api/farming/logs/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },
    async createFarmCrop(payload) {
      return request("/api/farming/crops", {
        method: "POST",
        body: payload,
      });
    },
    async updateFarmCrop(id, payload) {
      return request(`/api/farming/crops/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: payload,
      });
    },
    async uploadFarmPhoto(payload) {
      return request("/api/farming/photo", {
        method: "POST",
        body: payload,
        timeoutMs: CONFIG.ANALYZE_TIMEOUT_MS,
      });
    },
    async fetchFarmPhotoBlob(photoKey, opts = {}) {
      const encoded = String(photoKey || "")
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      return requestBlob(`/api/farming/photo/${encoded}`, opts);
    },
    async parseFarmMemo(payload, { signal } = {}) {
      return request("/api/farming/ai/parse", {
        method: "POST",
        body: payload,
        timeoutMs: CONFIG.ANALYZE_TIMEOUT_MS,
        signal,
      });
    },
    async diagnoseFarmPhoto(payload, { signal } = {}) {
      return request("/api/farming/ai/diagnose", {
        method: "POST",
        body: payload,
        timeoutMs: CONFIG.ANALYZE_TIMEOUT_MS,
        signal,
      });
    },
    async getFarmCropGuide(payload, { signal } = {}) {
      return request("/api/farming/ai/guide", {
        method: "POST",
        body: payload,
        timeoutMs: CONFIG.ANALYZE_TIMEOUT_MS,
        signal,
      });
    },
  };
}
