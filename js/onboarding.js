export const KEY_PATTERN = /^[A-Za-z0-9._~-]{8,128}$/;
export const API_BASE_MAX_LENGTH = 200;

/**
 * Validates and normalizes an API base URL (https:// or local dev http://localhost|127.0.0.1).
 */
export function normalizeApiBase(raw = "") {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > API_BASE_MAX_LENGTH) return "";

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return "";
  }

  if (url.username || url.password || url.search || url.hash) return "";
  if (url.pathname && url.pathname !== "/") return "";

  if (url.protocol === "https:" && url.hostname) {
    return url.origin;
  }
  if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
    return url.origin;
  }
  return "";
}

/**
 * Resolves the active API base URL, pinning to CONFIG.API_BASE_URL if provided.
 */
export function resolveApiBase(configValue = "", storedValue = "") {
  return normalizeApiBase(configValue) || normalizeApiBase(storedValue) || "";
}

/**
 * Parses route, family key, and worker API URL from location.hash without mutating state.
 */
export function parseHashParts(hash = "") {
  const raw = String(hash || "").replace(/^#/, "").trim();
  if (!raw) return { route: "", key: null, api: null, invalid: false };

  let route = "";
  let key = null;
  let api = null;
  let invalid = false;

  for (const part of raw.split("&")) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("key=")) {
      let decoded = "";
      try {
        decoded = decodeURIComponent(trimmed.slice(4)).trim();
      } catch {
        decoded = "";
      }
      if (KEY_PATTERN.test(decoded)) {
        key = decoded;
      } else {
        invalid = true;
      }
    } else if (trimmed.startsWith("api=")) {
      let decoded = "";
      try {
        decoded = decodeURIComponent(trimmed.slice(4)).trim();
      } catch {
        decoded = "";
      }
      const normApi = normalizeApiBase(decoded);
      if (normApi) {
        api = normApi;
      } else {
        invalid = true;
      }
    } else if (!trimmed.includes("=") && !route) {
      route = trimmed;
    }
  }

  if (api && !key) {
    invalid = true;
  }

  return { route, key, api, invalid };
}

/**
 * Builds a clean hash with key and api parameters stripped out.
 */
export function buildCleanHash(hash = "", defaultRoute = "english") {
  const { route } = parseHashParts(hash);
  return `#${route || defaultRoute}`;
}

/**
 * Extracts and validates an onboarding link pasted inside arbitrary surrounding text.
 */
export function parseOnboardingLink(text = "") {
  if (typeof text !== "string") return null;
  const match = text.match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return null;

  let url;
  try {
    url = new URL(match[0]);
  } catch {
    return null;
  }

  const parts = parseHashParts(url.hash);
  if (parts.invalid || !parts.key) return null;
  return { key: parts.key, api: parts.api };
}

/**
 * Detects common mobile in-app WebViews (KakaoTalk, Naver, Instagram, Facebook, Line, Band, Android wv).
 */
export function detectInAppBrowser(userAgent = "") {
  const ua = String(userAgent || "");
  let app = null;

  if (/KAKAOTALK/i.test(ua)) app = "kakaotalk";
  else if (/NAVER\(inapp/i.test(ua)) app = "naver";
  else if (/Instagram/i.test(ua)) app = "instagram";
  else if (/FBAN|FBAV/i.test(ua)) app = "facebook";
  else if (/\bLine\//i.test(ua)) app = "line";
  else if (/BAND\//i.test(ua)) app = "band";
  else if (/;\s*wv\)/i.test(ua)) app = "webview";

  let platform = "other";
  if (/Android/i.test(ua)) platform = "android";
  else if (/iPhone|iPad|iPod/i.test(ua)) platform = "ios";

  return {
    isInApp: Boolean(app),
    app,
    platform,
  };
}

/**
 * Builds a direct external-browser launch URL when supported without dropping the #key fragment.
 */
export function buildExternalOpenUrl(href, detection) {
  if (!href || !detection?.isInApp) return null;
  if (detection.app === "kakaotalk") {
    return `kakaotalk://web/openExternal?url=${encodeURIComponent(href)}`;
  }
  return null;
}

/**
 * Returns simple Korean instructions to open the current page in Chrome or Safari.
 */
export function getManualOpenGuide(detection) {
  if (detection?.platform === "android") {
    return "오른쪽 위 ⋮ 메뉴를 누르고 '다른 브라우저로 열기' 또는 'Chrome으로 열기'를 눌러 주세요.";
  }
  if (detection?.platform === "ios") {
    return "오른쪽 아래(또는 위) 공유·… 메뉴를 누르고 'Safari로 열기'를 눌러 주세요.";
  }
  return "주소를 복사해서 크롬이나 사파리에 붙여 넣어 주세요.";
}

/**
 * Decides the startup onboarding step before storing or clearing #key/#api.
 */
export function resolveOnboarding({ hash = "", userAgent = "", storedKey = "" } = {}) {
  const { key, api, invalid } = parseHashParts(hash);
  const detection = detectInAppBrowser(userAgent);

  if (invalid) {
    return { action: "invalid-link", detection };
  }
  if (key && detection.isInApp) {
    return { action: "open-external", key, api, detection };
  }
  if (key) {
    return { action: "store-key", key, api, detection };
  }
  if (storedKey) {
    return { action: "ready", key: storedKey, detection };
  }
  return { action: "no-key", detection };
}
