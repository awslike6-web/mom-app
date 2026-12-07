import { CONFIG } from "./config.js";
import { escapeHtml, showToast } from "./ui.js";

/**
 * Computes effective CSS --font-scale from remote baseScale and user step (0..2).
 */
export function computeFontScale(baseScale = 1.2, step = 0) {
  const base = typeof baseScale === "number" && !Number.isNaN(baseScale) ? baseScale : 1.2;
  const safeStep = typeof step === "number" && !Number.isNaN(step) ? Math.max(0, Math.min(2, Math.round(step))) : 0;
  return Math.min(2.0, Math.max(0.8, Number((base + safeStep * 0.15).toFixed(2))));
}

/**
 * Returns platform-specific home screen installation instructions in plain Korean.
 */
export function getHomeScreenGuide(platform = "other") {
  if (platform === "android") {
    return "크롬 오른쪽 위 ⋮ 메뉴에서 '홈 화면에 추가'를 눌러 주세요.";
  }
  if (platform === "ios") {
    return "사파리 아래쪽 공유 버튼(□↑)을 누르고 '홈 화면에 추가'를 눌러 주세요. 처음 열 때 받은 링크를 한 번 더 붙여 넣어 주세요.";
  }
  return "브라우저 메뉴에서 '홈 화면에 추가' 또는 '앱 설치'를 눌러 주세요.";
}

/**
 * Opens the full-screen senior-friendly settings sheet.
 */
export function openSettings({
  overlayRoot,
  store,
  config,
  tts,
  connectionLabel,
  platform = "other",
  getInstallPrompt = () => null,
  clearInstallPrompt = () => {},
  onChange,
}) {
  const doc = globalThis.document;
  if (!overlayRoot || !doc) return;

  const previousFocus = doc.activeElement;
  let currentRate = Number.parseFloat(store.getString(CONFIG.STORAGE_KEYS.TTS_RATE, ""));
  if (!CONFIG.TTS_RATE_OPTIONS.some((o) => o.value === currentRate)) {
    currentRate = config.ttsRate;
  }
  let currentStep = Number.parseInt(store.getString(CONFIG.STORAGE_KEYS.FONT_STEP, "0"), 10);
  if (Number.isNaN(currentStep) || currentStep < 0 || currentStep > 2) {
    currentStep = 0;
  }
  let confirmDisconnect = false;

  function close() {
    doc.removeEventListener("keydown", onKeyDown);
    overlayRoot.innerHTML = "";
    if (previousFocus && typeof previousFocus.focus === "function") {
      previousFocus.focus();
    }
  }

  function onKeyDown(e) {
    if (e.key === "Escape") close();
  }

  function renderHomeScreenSection() {
    const win = globalThis.window;
    const nav = globalThis.navigator;
    const isStandalone = Boolean(
      win?.matchMedia?.("(display-mode: standalone)")?.matches || nav?.standalone
    );

    if (isStandalone) {
      return `<div class="guide-box">이미 홈 화면 앱으로 쓰고 계세요 👍</div>`;
    }
    if (getInstallPrompt?.()) {
      return `<button type="button" id="installAppBtn" class="btn btn-soft btn-block">📲 홈 화면에 추가</button>`;
    }
    return `<div class="guide-box">${escapeHtml(getHomeScreenGuide(platform))}</div>`;
  }

  function render() {
    const rateButtons = CONFIG.TTS_RATE_OPTIONS.map((opt) => {
      const active = Math.abs(currentRate - opt.value) < 0.01;
      return `<button type="button" class="seg-btn${active ? " is-active" : ""}" data-rate="${opt.value}" aria-pressed="${active}">${escapeHtml(opt.label)}</button>`;
    }).join("");

    const fontButtons = CONFIG.FONT_STEPS.map((fs) => {
      const active = currentStep === fs.step;
      return `<button type="button" class="seg-btn${active ? " is-active" : ""}" data-step="${fs.step}" aria-pressed="${active}">${escapeHtml(fs.label)}</button>`;
    }).join("");

    overlayRoot.innerHTML = `
      <div class="overlay" id="settingsOverlay" role="dialog" aria-modal="true" aria-labelledby="settingsTitle">
        <div class="overlay-card">
          <h2 id="settingsTitle" class="overlay-title" tabindex="-1">⚙️ 화면 · 소리 설정</h2>

          <div class="field">
            <span class="field-label">글씨 크기</span>
            <div class="segmented" role="group" aria-label="글씨 크기 선택">${fontButtons}</div>
          </div>

          <div class="field">
            <span class="field-label">영어 소리 빠르기</span>
            <div class="segmented" role="group" aria-label="소리 빠르기 선택">${rateButtons}</div>
            <button type="button" id="testTtsBtn" class="btn btn-soft btn-block">🔊 목소리 들어 보기</button>
          </div>

          <div class="field">
            <span class="field-label">📲 홈 화면에 추가</span>
            ${renderHomeScreenSection()}
          </div>

          <div class="guide-box">
            연결 상태: <strong>${escapeHtml(connectionLabel)}</strong>
          </div>

          <button type="button" id="disconnectBtn" class="btn ${confirmDisconnect ? "btn-danger" : "btn-ghost"} btn-block">
            ${confirmDisconnect ? "정말 이 기기 연결을 끊을까요? (한 번 더 누르기)" : "이 기기 연결 해제"}
          </button>

          <button type="button" id="closeSettingsBtn" class="btn btn-primary btn-block">닫기</button>
        </div>
      </div>
    `;

    overlayRoot.querySelector("#settingsOverlay")?.addEventListener("click", (e) => {
      if (e.target?.id === "settingsOverlay") close();
    });
    overlayRoot.querySelector("#closeSettingsBtn")?.addEventListener("click", close);

    overlayRoot.querySelectorAll("[data-step]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentStep = Number.parseInt(btn.getAttribute("data-step") || "0", 10);
        store.setString(CONFIG.STORAGE_KEYS.FONT_STEP, String(currentStep));
        onChange?.({ fontStep: currentStep, ttsRate: currentRate });
        render();
      });
    });

    overlayRoot.querySelectorAll("[data-rate]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentRate = Number.parseFloat(btn.getAttribute("data-rate") || "0.85");
        store.setString(CONFIG.STORAGE_KEYS.TTS_RATE, String(currentRate));
        onChange?.({ fontStep: currentStep, ttsRate: currentRate });
        render();
      });
    });

    overlayRoot.querySelector("#testTtsBtn")?.addEventListener("click", () => {
      if (!tts?.speak("Have a wonderful day!")) {
        showToast("이 화면에서는 소리가 안 나와요. 크롬이나 사파리로 열어 주세요.", { tone: "warn" });
      }
    });

    overlayRoot.querySelector("#installAppBtn")?.addEventListener("click", async () => {
      const promptEvt = getInstallPrompt?.();
      if (!promptEvt) return;
      try {
        await promptEvt.prompt();
      } catch {
        // Ignore prompt errors
      } finally {
        clearInstallPrompt?.();
        render();
      }
    });

    overlayRoot.querySelector("#disconnectBtn")?.addEventListener("click", () => {
      if (!confirmDisconnect) {
        confirmDisconnect = true;
        render();
        return;
      }
      store.remove(CONFIG.STORAGE_KEYS.FAMILY_KEY);
      store.remove(CONFIG.STORAGE_KEYS.API_BASE);
      store.remove(CONFIG.STORAGE_KEYS.DEMO_ACK);
      store.remove(CONFIG.STORAGE_KEYS.CONFIG_CACHE);
      store.remove(CONFIG.STORAGE_KEYS.ITEMS_CACHE);
      store.remove(CONFIG.STORAGE_KEYS.PENDING_REVIEWS);
      close();
      globalThis.location?.reload?.();
    });
  }

  doc.addEventListener("keydown", onKeyDown);
  render();
  overlayRoot.querySelector("#settingsTitle")?.focus({ preventScroll: true });
}
