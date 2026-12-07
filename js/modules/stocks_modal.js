import { toFriendlyMessage } from "../api.js";
import { CONFIG } from "../config.js";
import { compressImageFile } from "../image.js";
import { escapeHtml, withButtonLock } from "../ui.js";

export const SAFETY_DISCLAIMER =
  "실시간 매매용이 아닌 참고·위험 확인용이며, 기본 통과가 주가 상승을 보장하지 않습니다";

export function getRiskMeta(level) {
  if (level === "danger") {
    return { emoji: "🔴", label: "피하는 게 좋아요", className: "risk-danger" };
  }
  if (level === "caution") {
    return { emoji: "🟡", label: "한 번 더 확인하세요", className: "risk-caution" };
  }
  if (level === "unknown") {
    return { emoji: "⚪", label: "시세를 확인 못 했어요", className: "risk-unknown" };
  }
  return { emoji: "🟢", label: "눈에 띄는 위험 신호 없음", className: "risk-safe" };
}

export function formatStockPrice(price, currency = "KRW", market = "국내") {
  if (typeof price !== "number" || !Number.isFinite(price)) return "시세 확인 중";
  if (market === "미국" || currency === "USD") {
    return `$${price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `${Math.round(price).toLocaleString("ko-KR")}원`;
}

export function formatChangeRate(changeRate) {
  if (typeof changeRate !== "number" || !Number.isFinite(changeRate)) return "-";
  if (changeRate > 0) return `▲ +${changeRate.toFixed(2)}%`;
  if (changeRate < 0) return `▼ ${changeRate.toFixed(2)}%`;
  return "0.00%";
}

export function getChangeClass(changeRate) {
  if (typeof changeRate !== "number" || !Number.isFinite(changeRate) || changeRate === 0) {
    return "is-flat";
  }
  return changeRate > 0 ? "is-up" : "is-down";
}

export function formatKstClock(isoStr) {
  if (!isoStr || typeof isoStr !== "string") return "";
  const match = isoStr.match(/(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!match) return isoStr;
  return `${match[2]}/${match[3]} ${match[4]}:${match[5]} 기준`;
}

export function renderRiskBoxHtml(risk, titlePrefix = "5초 안전 검문소") {
  const meta = getRiskMeta(risk?.level);
  const badges = Array.isArray(risk?.badges) ? risk.badges : [];
  const reasons = Array.isArray(risk?.easyReasons) && risk.easyReasons.length > 0
    ? risk.easyReasons
    : ["큰 위험 신호가 보이지 않아요."];

  return `
    <div class="risk-box ${meta.className}">
      <p class="risk-box-title">${meta.emoji} ${escapeHtml(titlePrefix)}: ${escapeHtml(risk?.label || meta.label)}</p>
      ${badges.length > 0 ? `
        <div class="stock-badges-row">
          ${badges.map((b) => `<span class="risk-badge ${meta.className}">${escapeHtml(b)}</span>`).join("")}
        </div>
      ` : ""}
      <ul class="risk-reason-list">
        ${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
      </ul>
      <p class="disclaimer-note">${escapeHtml(risk?.disclaimer || SAFETY_DISCLAIMER)}</p>
    </div>
  `;
}

/**
 * Opens a 1-step confirmation dialog before removing a stock from the user's list.
 */
export function openConfirmDeleteModal(ctx, stockName, onConfirm) {
  const root = ctx.overlayRoot;
  if (!root) return;

  root.innerHTML = `
    <div id="stockDeleteOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="stockDeleteTitle">
      <div class="overlay-card">
        <h2 id="stockDeleteTitle" class="overlay-title">목록에서 뺄까요?</h2>
        <p class="overlay-desc"><strong>${escapeHtml(stockName)}</strong>을(를) 내 종목 목록에서 뺍니다.<br />나중에 다시 담으시면 적어 두신 한 줄 메모는 그대로 돌아와요.</p>
        <div class="btn-stack">
          <button type="button" id="confirmDeleteStockBtn" class="btn btn-danger btn-block">목록에서 빼기</button>
          <button type="button" id="cancelDeleteStockBtn" class="btn btn-ghost btn-block">취소</button>
        </div>
      </div>
    </div>
  `;

  const close = () => { root.innerHTML = ""; };
  root.querySelector("#cancelDeleteStockBtn")?.addEventListener("click", close);

  const confirmBtn = root.querySelector("#confirmDeleteStockBtn");
  confirmBtn?.addEventListener("click", async () => {
    await withButtonLock(confirmBtn, async () => {
      const ok = await onConfirm?.();
      if (ok) close();
    }, { busyText: "빼는 중…" });
  });
}

/**
 * Opens the stock search + 5-second safety check + add-to-list modal.
 */
export function openStockSearchModal(ctx, { onAdded } = {}) {
  const root = ctx.overlayRoot;
  if (!root) return;

  const state = {
    query: "",
    searching: false,
    candidates: [],
    searchedOnce: false,
    selected: null,
    checking: false,
    checkResult: null,
    loadingAi: false,
    group: "관심",
    memo: "",
    errorText: "",
    closed: false,
    abortController: null,
  };

  function close() {
    state.closed = true;
    state.abortController?.abort();
    state.abortController = null;
    root.innerHTML = "";
  }

  async function runSearch() {
    const q = state.query.trim();
    if (!q) {
      ctx.toast("종목 이름이나 숫자 코드를 입력해 주세요.", { tone: "warn" });
      return;
    }
    state.searching = true;
    state.errorText = "";
    state.selected = null;
    state.checkResult = null;
    render();

    try {
      const res = await ctx.api.searchStocks(q);
      if (state.closed) return;
      state.candidates = Array.isArray(res?.candidates) ? res.candidates : [];
      state.searchedOnce = true;
    } catch (err) {
      if (state.closed) return;
      state.errorText = toFriendlyMessage(err);
    } finally {
      state.searching = false;
      if (!state.closed) render();
    }
  }

  async function runCheck(cand, includeAi = false) {
    state.abortController?.abort();
    const controller = new AbortController();
    state.abortController = controller;
    state.selected = cand;
    if (includeAi) state.loadingAi = true;
    else {
      state.checking = true;
      state.checkResult = null;
    }
    state.errorText = "";
    render();

    try {
      const res = await ctx.api.checkStock(
        { name: cand.name, ticker: cand.ticker, market: cand.market, includeAi },
        { signal: controller.signal }
      );
      if (state.closed || controller.signal.aborted) return;
      state.checkResult = res;
    } catch (err) {
      if (state.closed || err?.code === "aborted") return;
      state.errorText = toFriendlyMessage(err);
    } finally {
      if (state.abortController === controller) {
        state.abortController = null;
      }
      state.checking = false;
      state.loadingAi = false;
      if (!state.closed) render();
    }
  }

  function render() {
    if (state.closed) return;
    const res = state.checkResult;
    const quote = res?.quote;

    root.innerHTML = `
      <div id="stockSearchOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="stockSearchTitle">
        <div class="overlay-card">
          <div class="modal-header-row">
            <h2 id="stockSearchTitle" class="overlay-title">종목 검색 · 5초 안전 확인</h2>
            <button type="button" id="closeStockSearchBtn" class="modal-close-btn">닫기</button>
          </div>
          <p class="overlay-desc">목록에 담지 않아도 먼저 위험 신호가 있는지 바로 확인해 드려요.</p>

          <div class="search-row">
            <input id="stockSearchInput" type="text" class="input" value="${escapeHtml(state.query)}" placeholder="종목명 또는 티커 입력 (예: 한빛전자, ACME)" />
            <button type="button" id="stockSearchSubmitBtn" class="btn btn-primary" ${state.searching ? "disabled" : ""}>
              ${state.searching ? "찾는 중…" : "🔍 검색"}
            </button>
          </div>

          ${state.errorText ? `
            <div class="banner is-warn" role="status">
              <p class="banner-text">${escapeHtml(state.errorText)}</p>
            </div>
          ` : ""}

          ${state.searchedOnce && !state.selected ? (
            state.candidates.length > 0 ? `
              <div class="list-stack">
                ${state.candidates.map((c, idx) => `
                  <button type="button" class="candidate-row" data-cand-idx="${idx}">
                    <span>
                      <strong>${escapeHtml(c.name)}</strong><br />
                      <span class="stock-meta">${escapeHtml(c.market)} · ${escapeHtml(c.ticker)} (${escapeHtml(c.exchange || "")})</span>
                    </span>
                    <span class="badge">안전 확인 →</span>
                  </button>
                `).join("")}
              </div>
            ` : `
              <div class="guide-box">검색 결과를 찾지 못했어요. 정확한 종목명이나 6자리 코드로 다시 검색해 주세요.</div>
            `
          ) : ""}

          ${state.checking ? `
            <div class="card center-state">
              <div class="spinner" aria-hidden="true"></div>
              <p class="overlay-desc">위험 신호가 있는지 살펴보고 있어요…</p>
            </div>
          ` : ""}

          ${res && quote ? `
            <div class="card">
              <div class="stock-card-top">
                <div class="stock-name-wrap">
                  <p class="stock-name">${escapeHtml(quote.name)}</p>
                  <span class="stock-meta">${escapeHtml(quote.market)} · ${escapeHtml(quote.ticker)}</span>
                </div>
                <div class="stock-price-wrap">
                  <span class="stock-price">${escapeHtml(formatStockPrice(quote.price, quote.currency, quote.market))}</span>
                  <span class="stock-change ${getChangeClass(quote.changeRate)}">${escapeHtml(formatChangeRate(quote.changeRate))}</span>
                </div>
              </div>

              ${renderRiskBoxHtml(res.risk)}

              ${res.aiGuide ? `
                <div class="terms-box">
                  <p class="section-label">🤖 AI 뉴스 쉬운 풀이</p>
                  <ul class="briefing-lines">
                    ${(res.aiGuide.summary3Lines || []).map((line) => `<li>${escapeHtml(line)}</li>`).join("")}
                  </ul>
                  ${Array.isArray(res.aiGuide.terms) && res.aiGuide.terms.length > 0 ? `
                    <div class="list-stack">
                      ${res.aiGuide.terms.map((t) => `<div class="term-item"><strong>${escapeHtml(t.word)}:</strong> ${escapeHtml(t.easy)}</div>`).join("")}
                    </div>
                  ` : ""}
                </div>
              ` : `
                <button type="button" id="checkAiGuideBtn" class="btn btn-soft btn-block" ${state.loadingAi ? "disabled" : ""}>
                  ${state.loadingAi ? "AI가 뉴스를 풀고 있어요…" : "🤖 AI 뉴스 풀이도 보기"}
                </button>
              `}

              <div class="field">
                <span class="field-label">내 목록 구분</span>
                <div class="group-segment">
                  <button type="button" class="seg-btn${state.group === "관심" ? " is-active" : ""}" data-add-group="관심">관심 종목</button>
                  <button type="button" class="seg-btn${state.group === "보유" ? " is-active" : ""}" data-add-group="보유">보유 종목</button>
                </div>
              </div>

              <div class="field">
                <label class="field-label" for="addStockMemoInput">한 줄 메모 (선택)</label>
                <input id="addStockMemoInput" type="text" class="input" maxlength="200" value="${escapeHtml(state.memo)}" placeholder="예: 배당 확인용 / 자녀 추천" />
              </div>

              <div class="btn-stack">
                <button type="button" id="addToListBtn" class="btn btn-primary btn-block">＋ 내 목록에 담기</button>
                <button type="button" id="backToCandidatesBtn" class="btn btn-ghost btn-block">다른 종목 고르기</button>
              </div>
            </div>
          ` : ""}
        </div>
      </div>
    `;

    root.querySelector("#closeStockSearchBtn")?.addEventListener("click", close);

    const searchInput = root.querySelector("#stockSearchInput");
    searchInput?.addEventListener("input", (e) => { state.query = e.target.value; });
    searchInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runSearch();
      }
    });
    root.querySelector("#stockSearchSubmitBtn")?.addEventListener("click", runSearch);

    root.querySelectorAll("[data-cand-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-cand-idx"));
        const cand = state.candidates[idx];
        if (cand) runCheck(cand, false);
      });
    });

    root.querySelector("#checkAiGuideBtn")?.addEventListener("click", () => {
      if (state.selected) runCheck(state.selected, true);
    });

    root.querySelectorAll("[data-add-group]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.group = btn.getAttribute("data-add-group") || "관심";
        render();
      });
    });

    root.querySelector("#addStockMemoInput")?.addEventListener("input", (e) => {
      state.memo = e.target.value;
    });

    root.querySelector("#backToCandidatesBtn")?.addEventListener("click", () => {
      state.selected = null;
      state.checkResult = null;
      render();
    });

    const addBtn = root.querySelector("#addToListBtn");
    addBtn?.addEventListener("click", async () => {
      if (!quote) return;
      await withButtonLock(addBtn, async () => {
        try {
          const added = await ctx.api.addStockItem({
            name: quote.name,
            ticker: quote.ticker,
            market: quote.market,
            group: state.group,
            memo: state.memo.trim(),
          });
          if (added?.restored) {
            ctx.toast(
              added.memoPreserved
                ? "예전 메모와 함께 다시 목록에 담았어요 😊"
                : "다시 목록에 담았어요 😊"
            );
          } else if (added?.alreadyExists) {
            ctx.toast("이미 목록에 있는 종목이에요.");
          } else {
            ctx.toast("내 종목 목록에 담았어요 😊");
          }
          close();
          await onAdded?.();
        } catch (err) {
          ctx.toast(toFriendlyMessage(err), { tone: "danger" });
        }
      }, { busyText: "담는 중…" });
    });
  }

  render();
}

/**
 * Opens the capture / question easy explanation modal using multimodal analysis.
 */
export function openStockExplainModal(ctx) {
  const root = ctx.overlayRoot;
  if (!root) return;

  const state = {
    image: null,
    text: "",
    loading: false,
    speaking: false,
    result: null,
    errorText: "",
    closed: false,
    abortController: null,
  };

  function close() {
    state.closed = true;
    state.abortController?.abort();
    state.abortController = null;
    ctx.tts?.stop?.();
    root.innerHTML = "";
  }

  async function handleFile(file) {
    if (!file) return;
    try {
      const compressed = await compressImageFile(file);
      if (state.closed) return;
      state.image = compressed;
      state.errorText = "";
      render();
    } catch (err) {
      if (state.closed) return;
      ctx.toast(err?.userMessage || "사진을 불러오지 못했어요.", { tone: "warn" });
    }
  }

  async function runExplain() {
    if (!state.image && !state.text.trim()) return;
    state.abortController?.abort();
    const controller = new AbortController();
    state.abortController = controller;
    state.loading = true;
    state.errorText = "";
    state.result = null;
    render();

    try {
      const res = await ctx.api.explainStock(
        {
          text: state.text.trim() || undefined,
          imageBase64: state.image?.base64 || undefined,
          mimeType: state.image?.mimeType || undefined,
        },
        { signal: controller.signal }
      );
      if (state.closed || controller.signal.aborted) return;
      state.result = res;
    } catch (err) {
      if (state.closed || err?.code === "aborted") return;
      state.errorText = toFriendlyMessage(err);
    } finally {
      if (state.abortController === controller) {
        state.abortController = null;
      }
      state.loading = false;
      if (!state.closed) render();
    }
  }

  function render() {
    if (state.closed) return;
    const canSubmit = Boolean(state.image || state.text.trim());
    root.innerHTML = `
      <div id="stockExplainOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="stockExplainTitle">
        <div class="overlay-card">
          <div class="modal-header-row">
            <h2 id="stockExplainTitle" class="overlay-title">캡처 · 질문 쉬운 풀이</h2>
            <button type="button" id="closeExplainModalBtn" class="modal-close-btn">닫기</button>
          </div>

          <div class="privacy-banner" role="note">
            🔒 계좌번호와 보유 잔액은 가리고 올려주세요
          </div>

          ${state.errorText ? `
            <div class="banner is-warn" role="status">
              <p class="banner-text">${escapeHtml(state.errorText)}</p>
            </div>
          ` : ""}

          ${!state.loading ? `
            <input id="stockExplainFileInput" type="file" accept="image/*" hidden />
            <button type="button" id="pickExplainPhotoBtn" class="btn btn-soft btn-block">📷 캡처 사진 올리기</button>

            ${state.image ? `
              <div class="thumb-wrap">
                <img src="${escapeHtml(state.image.previewUrl)}" alt="올린 캡처 사진" class="thumb" />
                <button type="button" id="clearExplainPhotoBtn" class="btn btn-ghost">사진 지우기</button>
              </div>
            ` : ""}

            <div class="field">
              <label class="field-label" for="stockExplainTextInput">궁금한 글이나 질문 적기</label>
              <textarea id="stockExplainTextInput" class="textarea" maxlength="${CONFIG.TEXT_MAX}" placeholder="예: 화면에 '유상증자'라고 나오는데 무슨 뜻인가요?">${escapeHtml(state.text)}</textarea>
            </div>

            <button type="button" id="runExplainBtn" class="btn btn-primary btn-block" ${canSubmit ? "" : "disabled"}>🔍 쉽게 풀이해 주세요</button>
          ` : `
            <div class="card center-state">
              <div class="spinner" aria-hidden="true"></div>
              <p class="overlay-desc">어머님이 읽기 쉽게 3줄로 정리하고 있어요…</p>
              <button type="button" id="cancelExplainBtn" class="btn btn-ghost btn-block">그만하기</button>
            </div>
          `}

          ${state.result ? `
            <div class="card" id="explainResultBox">
              <p class="section-label">쉬운 3줄 풀이</p>
              <ul class="briefing-lines">
                ${(state.result.summary3Lines || []).map((line) => `<li>${escapeHtml(line)}</li>`).join("")}
              </ul>
              ${Array.isArray(state.result.terms) && state.result.terms.length > 0 ? `
                <div class="terms-box">
                  <p class="section-label">어려운 말 풀이</p>
                  ${state.result.terms.map((t) => `<div class="term-item"><strong>${escapeHtml(t.word)}:</strong> ${escapeHtml(t.easy)}</div>`).join("")}
                </div>
              ` : ""}
              ${state.result.caution ? `
                <div class="guide-box">💡 ${escapeHtml(state.result.caution)}</div>
              ` : ""}
              <button type="button" id="speakExplainBtn" class="btn btn-soft btn-block">
                ${state.speaking ? "⏹ 읽기 멈추기" : "🔊 풀이 읽어주기"}
              </button>
            </div>
          ` : ""}
        </div>
      </div>
    `;

    root.querySelector("#closeExplainModalBtn")?.addEventListener("click", close);
    const fileInput = root.querySelector("#stockExplainFileInput");
    root.querySelector("#pickExplainPhotoBtn")?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", (e) => {
      const f = e.target?.files?.[0];
      if (f) handleFile(f);
    });
    root.querySelector("#clearExplainPhotoBtn")?.addEventListener("click", () => {
      state.image = null;
      render();
    });

    const textArea = root.querySelector("#stockExplainTextInput");
    const runBtn = root.querySelector("#runExplainBtn");
    textArea?.addEventListener("input", (e) => {
      state.text = e.target.value;
      if (runBtn) runBtn.disabled = !state.image && !state.text.trim();
    });

    runBtn?.addEventListener("click", runExplain);
    root.querySelector("#cancelExplainBtn")?.addEventListener("click", () => {
      state.abortController?.abort("aborted");
      state.loading = false;
      render();
    });

    root.querySelector("#speakExplainBtn")?.addEventListener("click", () => {
      if (!ctx.tts?.supported) {
        ctx.toast("이 화면에서는 소리가 안 나와요. 크롬이나 사파리로 열어 주세요.", { tone: "warn" });
        return;
      }
      if (state.speaking) {
        ctx.tts.stop();
        state.speaking = false;
        render();
        return;
      }
      const script = [
        ...(state.result?.summary3Lines || []),
        state.result?.caution || "",
      ]
        .filter(Boolean)
        .join(" ");
      state.speaking = ctx.tts.speak(script, {
        lang: "ko-KR",
        onEnd: () => {
          state.speaking = false;
          if (root.querySelector("#explainResultBox")) render();
        },
      });
      render();
    });
  }

  render();
}
