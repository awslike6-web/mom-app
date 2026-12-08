import { createApiClient } from "./api.js";
import { CONFIG } from "./config.js";
import { createDataService, normalizeConfig } from "./data.js";
import { createEnglishModule } from "./modules/english.js";
import { createFarmingModule } from "./modules/farming.js";
import { createPlaceholderModule } from "./modules/placeholder.js";
import { createStocksModule } from "./modules/stocks.js";
import {
  buildCleanHash,
  buildExternalOpenUrl,
  getManualOpenGuide,
  parseOnboardingLink,
  resolveApiBase,
  resolveOnboarding,
} from "./onboarding.js";
import { buildHash, parseRoute, resolveEnabledTabs } from "./router.js";
import { computeFontScale, openSettings } from "./settings.js";
import { getKstDateString } from "./srs.js";
import { createStore } from "./storage.js";
import { createTts } from "./tts.js";
import { copyText, createActionLock, escapeHtml, renderBanner, showToast } from "./ui.js";

function renderInAppOverlay(overlayRoot, detection, href) {
  const extUrl = buildExternalOpenUrl(href, detection);
  const guideText = getManualOpenGuide(detection);

  overlayRoot.innerHTML = `
    <div id="inAppOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="inAppTitle">
      <div class="overlay-card">
        <h2 id="inAppTitle" class="overlay-title">크롬이나 사파리에서 열어 주세요</h2>
        <p class="overlay-desc">이 화면에서는 저장과 영어 소리가 잘 안 될 수 있어요. 바깥 브라우저로 열면 바로 연결돼요.</p>
        ${extUrl ? `<button type="button" id="openExternalBtn" class="btn btn-primary btn-block">🌐 바깥 브라우저로 열기</button>` : ""}
        <button type="button" id="copyHrefBtn" class="btn btn-soft btn-block">📋 주소 복사하기</button>
        <div class="guide-box">${escapeHtml(guideText)}</div>
      </div>
    </div>
  `;

  overlayRoot.querySelector("#openExternalBtn")?.addEventListener("click", () => {
    if (extUrl && globalThis.location) {
      globalThis.location.href = extUrl;
    }
  });

  overlayRoot.querySelector("#copyHrefBtn")?.addEventListener("click", async () => {
    const ok = await copyText(href);
    showToast(ok ? "주소를 복사했어요. 크롬이나 사파리에 붙여 넣어 주세요." : "복사가 안 됐어요. 위 안내대로 메뉴에서 열어 주세요.");
  });

  if (extUrl && globalThis.location) {
    setTimeout(() => {
      try {
        globalThis.location.href = extUrl;
      } catch {
        // User can tap the primary button manually
      }
    }, 120);
  }
}

function bindPasteConnectHandlers(overlayRoot, store) {
  const input = overlayRoot.querySelector("#connectLinkInput");
  const connectBtn = overlayRoot.querySelector("#connectLinkBtn");
  const errorEl = overlayRoot.querySelector("#connectLinkError");

  connectBtn?.addEventListener("click", () => {
    const parsed = parseOnboardingLink(input?.value || "");
    if (!parsed) {
      if (errorEl) {
        errorEl.textContent = "링크를 다시 확인해 주세요.";
        errorEl.hidden = false;
      }
      return;
    }

    store.setString(CONFIG.STORAGE_KEYS.FAMILY_KEY, parsed.key);
    if (parsed.api) {
      store.setString(CONFIG.STORAGE_KEYS.API_BASE, parsed.api);
    }
    store.remove(CONFIG.STORAGE_KEYS.DEMO_ACK);

    const loc = globalThis.location;
    if (loc) {
      loc.hash = "#english";
      loc.reload();
    }
  });
}

function showConnectOverlay(overlayRoot, store) {
  return new Promise((resolve) => {
    overlayRoot.innerHTML = `
      <div id="connectOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="connectTitle">
        <div class="overlay-card">
          <h2 id="connectTitle" class="overlay-title">가족에게 받은 링크로 연결해 주세요</h2>
          <p class="overlay-desc">아직 이 기기가 연결되지 않았어요. 가족이 보내 준 전용 링크로 열거나 아래에 붙여 넣어 주세요.</p>
          <div class="field">
            <label class="field-label" for="connectLinkInput">받은 링크를 여기에 붙여 넣기</label>
            <textarea id="connectLinkInput" class="textarea" rows="3" placeholder="https://.../#key=...&amp;api=..."></textarea>
          </div>
          <p id="connectLinkError" class="banner-text" hidden></p>
          <button type="button" id="connectLinkBtn" class="btn btn-primary btn-block">연결하기</button>
          <button type="button" id="demoContinueBtn" class="btn btn-soft btn-block">체험 모드로 둘러보기</button>
        </div>
      </div>
    `;

    bindPasteConnectHandlers(overlayRoot, store);
    overlayRoot.querySelector("#demoContinueBtn")?.addEventListener("click", () => {
      store.setString(CONFIG.STORAGE_KEYS.DEMO_ACK, "1");
      overlayRoot.innerHTML = "";
      resolve();
    });
  });
}

function showInvalidLinkOverlay(overlayRoot, store) {
  return new Promise((resolve) => {
    overlayRoot.innerHTML = `
      <div id="invalidLinkOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="invalidLinkTitle">
        <div class="overlay-card">
          <h2 id="invalidLinkTitle" class="overlay-title">링크가 올바르지 않아요</h2>
          <p class="overlay-desc">가족에게 링크를 다시 받아 주세요. 올바른 링크가 있다면 아래에 바로 붙여 넣을 수 있어요.</p>
          <div class="field">
            <label class="field-label" for="connectLinkInput">받은 링크를 여기에 붙여 넣기</label>
            <textarea id="connectLinkInput" class="textarea" rows="3" placeholder="https://.../#key=...&amp;api=..."></textarea>
          </div>
          <p id="connectLinkError" class="banner-text" hidden></p>
          <button type="button" id="connectLinkBtn" class="btn btn-primary btn-block">연결하기</button>
          <button type="button" id="closeInvalidLinkBtn" class="btn btn-ghost btn-block">닫기</button>
        </div>
      </div>
    `;

    bindPasteConnectHandlers(overlayRoot, store);
    overlayRoot.querySelector("#closeInvalidLinkBtn")?.addEventListener("click", () => {
      overlayRoot.innerHTML = "";
      resolve();
    });
  });
}

function getFontStep(store) {
  const raw = Number.parseInt(store.getString(CONFIG.STORAGE_KEYS.FONT_STEP, "0"), 10);
  if (Number.isNaN(raw) || raw < 0 || raw > 2) return 0;
  return raw;
}

function applyTitleAndScale(doc, config, store) {
  const titleEl = doc.getElementById("appTitle");
  if (titleEl) titleEl.textContent = config.appTitle;
  doc.title = config.appTitle;

  const step = getFontStep(store);
  const scale = computeFontScale(config.fontScale, step);
  doc.documentElement?.style?.setProperty("--font-scale", String(scale));
}

export async function boot() {
  const doc = globalThis.document;
  const win = globalThis.window;
  const loc = globalThis.location;
  const nav = globalThis.navigator;
  if (!doc || !win || !loc) return;

  let deferredInstallPrompt = null;
  win.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });

  const store = createStore();
  const overlayRoot = doc.getElementById("overlayRoot");
  const bannerHost = doc.getElementById("bannerHost");
  const modeBadge = doc.getElementById("modeBadge");
  const bottomTabsEl = doc.getElementById("bottomTabs");
  const appStage = doc.getElementById("appStage");
  const settingsBtn = doc.getElementById("settingsBtn");

  // Apply cached appearance right away to avoid flash
  const cachedConfig = normalizeConfig(store.getJson(CONFIG.STORAGE_KEYS.CONFIG_CACHE, {}));
  applyTitleAndScale(doc, cachedConfig, store);

  const storedKey = store.getString(CONFIG.STORAGE_KEYS.FAMILY_KEY, "");
  const onboarding = resolveOnboarding({
    hash: loc.hash,
    userAgent: nav?.userAgent || "",
    storedKey,
  });

  if (onboarding.action === "open-external") {
    renderInAppOverlay(overlayRoot, onboarding.detection, loc.href);
    return;
  }

  let apiBase = resolveApiBase(CONFIG.API_BASE_URL, store.getString(CONFIG.STORAGE_KEYS.API_BASE, ""));

  if (onboarding.action === "invalid-link") {
    try {
      win.history?.replaceState?.(null, "", loc.pathname + loc.search + buildCleanHash(loc.hash));
    } catch {
      // ignore history errors
    }
    await showInvalidLinkOverlay(overlayRoot, store);
  } else if (onboarding.action === "store-key") {
    store.setString(CONFIG.STORAGE_KEYS.FAMILY_KEY, onboarding.key);
    if (onboarding.api) {
      store.setString(CONFIG.STORAGE_KEYS.API_BASE, onboarding.api);
    }
    store.remove(CONFIG.STORAGE_KEYS.DEMO_ACK);
    try {
      win.history?.replaceState?.(null, "", loc.pathname + loc.search + buildCleanHash(loc.hash));
    } catch {
      // ignore history errors
    }
    apiBase = resolveApiBase(CONFIG.API_BASE_URL, store.getString(CONFIG.STORAGE_KEYS.API_BASE, ""));
    if (apiBase) {
      showToast("연결되었어요 😊");
    } else {
      renderBanner(bannerHost, {
        tone: "warn",
        text: "연결 링크에 서버 주소가 없어요. 가족에게 새 링크를 받아 주세요.",
      });
    }
  } else if (onboarding.action === "no-key") {
    if (store.getString(CONFIG.STORAGE_KEYS.DEMO_ACK, "") !== "1") {
      await showConnectOverlay(overlayRoot, store);
      apiBase = resolveApiBase(CONFIG.API_BASE_URL, store.getString(CONFIG.STORAGE_KEYS.API_BASE, ""));
    }
  }

  if (onboarding.detection.isInApp && onboarding.action !== "open-external") {
    renderBanner(bannerHost, {
      tone: "warn",
      text: "지금 화면에서는 소리가 안 나올 수 있어요. 크롬이나 사파리로 열면 더 잘 돼요.",
    });
  }

  const api = createApiClient({
    baseUrl: apiBase,
    getKey: () => store.getString(CONFIG.STORAGE_KEYS.FAMILY_KEY, ""),
  });

  const data = createDataService({
    api,
    store,
    loadSeed: async () => {
      const res = await globalThis.fetch(`${CONFIG.SEED_URL}?t=${Date.now()}`);
      if (!res.ok) throw new Error(`Seed HTTP ${res.status}`);
      return res.json();
    },
  });

  const cfgRes = await data.loadConfig();
  const state = {
    config: cfgRes.config,
    authError: cfgRes.authError,
    lastRenderDate: getKstDateString(),
    activeTabKey: "",
    activeModule: null,
    flushedOnce: false,
  };

  applyTitleAndScale(doc, state.config, store);

  function updateModeBadge(authErr = state.authError) {
    if (!modeBadge) return;
    if (authErr) {
      modeBadge.textContent = "연결 끊김";
      modeBadge.className = "mode-badge is-error";
      modeBadge.hidden = false;
    } else if (data.getMode() === "demo") {
      modeBadge.textContent = "체험 모드";
      modeBadge.className = "mode-badge";
      modeBadge.hidden = false;
    } else {
      modeBadge.hidden = true;
    }
  }

  updateModeBadge();
  if (state.authError) {
    renderBanner(bannerHost, {
      tone: "danger",
      text: "연결이 끊겼어요. 가족에게 받은 링크로 다시 열어 주세요.",
    });
  }

  const tts = createTts({
    getRate: () => {
      const saved = Number.parseFloat(store.getString(CONFIG.STORAGE_KEYS.TTS_RATE, ""));
      if (CONFIG.TTS_RATE_OPTIONS.some((o) => Math.abs(o.value - saved) < 0.01)) {
        return saved;
      }
      return state.config.ttsRate;
    },
  });

  if (!tts.supported) {
    renderBanner(bannerHost, {
      tone: "info",
      text: "이 화면에서는 소리가 안 나와요. 크롬이나 사파리로 열어 주세요.",
    });
  }

  const enabledTabs = resolveEnabledTabs(state.config.activeTabs);
  const lock = createActionLock();

  const ctx = {
    data,
    tts,
    store,
    config: state.config,
    api,
    toast: showToast,
    navigate: (tab, sub = "") => {
      loc.hash = buildHash(tab, sub);
    },
    lock,
    overlayRoot,
    onItemsSync: async () => {
      if (!state.flushedOnce && data.getMode() === "remote") {
        state.flushedOnce = true;
        await data.flushPendingReviews();
      }
    },
  };

  function renderBottomTabs(currentTabRoute) {
    if (!bottomTabsEl) return;
    if (enabledTabs.length < 2) {
      bottomTabsEl.hidden = true;
      bottomTabsEl.innerHTML = "";
      return;
    }
    bottomTabsEl.hidden = false;
    bottomTabsEl.innerHTML = enabledTabs
      .map((t) => {
        const active = t.route === currentTabRoute;
        return `
          <button type="button" class="bottom-tab${active ? " is-active" : ""}" data-tab-route="${escapeHtml(t.route)}" ${active ? 'aria-current="page"' : ""}>
            <span aria-hidden="true">${t.icon}</span>
            <span>${escapeHtml(t.label)}</span>
          </button>
        `;
      })
      .join("");

    bottomTabsEl.querySelectorAll("[data-tab-route]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetRoute = btn.getAttribute("data-tab-route");
        if (targetRoute) ctx.navigate(targetRoute);
      });
    });
  }

  function applyRoute(forceRemount = false) {
    const route = parseRoute(loc.hash, enabledTabs);
    const tabDef = enabledTabs.find((t) => t.route === route.tab) || enabledTabs[0];
    renderBottomTabs(tabDef.route);

    if (!forceRemount && state.activeTabKey === tabDef.route && state.activeModule) {
      state.activeModule.update?.(route);
      return;
    }

    state.activeModule?.unmount?.();
    state.activeTabKey = tabDef.route;
    state.activeModule = tabDef.module === "english"
      ? createEnglishModule(ctx)
      : tabDef.module === "stocks"
        ? createStocksModule(ctx)
        : tabDef.module === "farming"
          ? createFarmingModule(ctx)
          : createPlaceholderModule(ctx, tabDef);

    state.activeModule.mount(appStage, route);
    appStage?.focus?.({ preventScroll: true });
  }

  win.addEventListener("hashchange", () => applyRoute(false));
  win.addEventListener("online", () => {
    data.flushPendingReviews().catch(() => {});
  });

  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState !== "visible") return;
    const today = getKstDateString();
    if (today !== state.lastRenderDate) {
      state.lastRenderDate = today;
      applyRoute(true);
    }
  });

  settingsBtn?.addEventListener("click", () => {
    const connLabel = state.authError
      ? "연결이 끊겼어요"
      : data.getMode() === "remote"
        ? "연결됨"
        : "체험 모드";

    openSettings({
      overlayRoot,
      store,
      config: state.config,
      tts,
      connectionLabel: connLabel,
      platform: onboarding.detection.platform,
      getInstallPrompt: () => deferredInstallPrompt,
      clearInstallPrompt: () => { deferredInstallPrompt = null; },
      onChange: () => {
        applyTitleAndScale(doc, state.config, store);
      },
    });
  });

  applyRoute(true);
}

if (typeof document !== "undefined") {
  boot();
}
