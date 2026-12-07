import { toFriendlyMessage } from "../api.js";
import { CONFIG } from "../config.js";
import { escapeHtml, withButtonLock } from "../ui.js";
import {
  SAFETY_DISCLAIMER,
  formatChangeRate,
  formatKstClock,
  formatStockPrice,
  getChangeClass,
  getRiskMeta,
  openConfirmDeleteModal,
  openStockExplainModal,
  openStockSearchModal,
  renderRiskBoxHtml,
} from "./stocks_modal.js";

/**
 * Creates the senior-friendly stocks overview, 5-second safety check, and briefing module.
 */
export function createStocksModule(ctx) {
  const state = {
    container: null,
    unmounted: false,
    loading: false,
    loaded: false,
    overview: { updatedAt: "", summaryText: "", items: [] },
    selectedId: null,
    detailLoading: false,
    detailBriefing: null,
    detailError: "",
    memoDraft: "",
    speaking: false,
    abortController: null,
  };

  function readOverviewCache() {
    const cached = ctx.store?.getJson?.(CONFIG.STORAGE_KEYS.STOCKS_OVERVIEW_CACHE, null);
    if (!cached || typeof cached !== "object" || !cached.data) return null;
    if (Date.now() - Number(cached.savedAt || 0) >= CONFIG.STOCKS_OVERVIEW_TTL_MS) {
      return null;
    }
    return cached.data;
  }

  function writeOverviewCache(data) {
    ctx.store?.setJson?.(CONFIG.STORAGE_KEYS.STOCKS_OVERVIEW_CACHE, {
      savedAt: Date.now(),
      data,
    });
  }

  async function loadOverview(force = false) {
    if (!ctx.api?.isConfigured?.()) {
      state.loaded = true;
      state.loading = false;
      render();
      return;
    }

    if (!force) {
      const cached = readOverviewCache();
      if (cached) {
        state.overview = cached;
        state.loaded = true;
        render();
        return;
      }
    }

    state.loading = true;
    render();
    try {
      const data = await ctx.api.getStocksOverview(force);
      if (state.unmounted) return;
      state.overview = {
        updatedAt: data?.updatedAt || "",
        summaryText: data?.summaryText || "",
        items: Array.isArray(data?.items) ? data.items : [],
      };
      state.loaded = true;
      writeOverviewCache(state.overview);
    } catch (err) {
      if (!state.unmounted) {
        ctx.toast(toFriendlyMessage(err), { tone: "danger" });
      }
    } finally {
      state.loading = false;
      if (!state.unmounted) render();
    }
  }

  async function loadDetailBriefing(item, forceRefresh = false) {
    state.abortController?.abort();
    const controller = new AbortController();
    state.abortController = controller;
    state.detailLoading = true;
    state.detailError = "";
    render();

    try {
      const data = await ctx.api.getStockBriefing(item.id, forceRefresh, {
        signal: controller.signal,
      });
      if (state.unmounted || controller.signal.aborted || state.selectedId !== item.id) return;
      state.detailBriefing = data;
      // Reflect updated oneLine / riskLevel back into overview list & cache
      state.overview.items = state.overview.items.map((it) =>
        it.id === item.id
          ? {
              ...it,
              riskLevel: data?.risk?.level || it.riskLevel,
              oneLine: data?.oneLine || it.oneLine,
              briefingAt: data?.cachedAt || it.briefingAt,
            }
          : it
      );
      writeOverviewCache(state.overview);
    } catch (err) {
      if (err?.code === "aborted" || state.unmounted || state.selectedId !== item.id) return;
      state.detailError = toFriendlyMessage(err);
    } finally {
      if (state.abortController === controller) {
        state.abortController = null;
        state.detailLoading = false;
      }
      if (!state.unmounted && state.selectedId === item.id) render();
    }
  }

  function openDetail(item) {
    ctx.tts?.stop?.();
    state.speaking = false;
    state.selectedId = item.id;
    state.memoDraft = item.memo || "";
    state.detailBriefing = null;
    state.detailError = "";
    loadDetailBriefing(item, false);
  }

  function closeDetail() {
    state.abortController?.abort();
    ctx.tts?.stop?.();
    state.speaking = false;
    state.selectedId = null;
    state.detailBriefing = null;
    state.detailError = "";
    render();
  }

  function renderMain(root) {
    const isDemo = !ctx.api?.isConfigured?.();
    const items = state.overview?.items || [];
    const timeLabel = formatKstClock(state.overview?.updatedAt);

    root.innerHTML = `
      <section class="stocks-summary-card">
        <div class="stocks-summary-head">
          <div>
            <h2 class="stocks-heading">📈 내 종목 한눈에</h2>
            ${timeLabel ? `<p class="stocks-time">${escapeHtml(timeLabel)}</p>` : ""}
          </div>
          ${!isDemo ? `
            <button type="button" id="stocksRefreshBtn" class="btn btn-soft stocks-refresh-btn" ${state.loading ? "disabled" : ""}>
              ${state.loading ? "불러오는 중…" : "🔄 새로고침"}
            </button>
          ` : ""}
        </div>
        <p class="stocks-summary-text">
          ${isDemo
            ? "체험 모드에서는 내 주식 목록을 불러올 수 없어요. 가족이 보낸 연결 링크로 열면 바로 쓰실 수 있어요."
            : escapeHtml(state.overview?.summaryText || "종목 정보를 불러오고 있어요.")}
        </p>
      </section>

      ${!isDemo ? `
        <div class="stocks-actions-grid">
          <button type="button" id="openStockSearchBtn" class="btn btn-primary btn-block">🔍 종목 검색 · 5초 안전 확인</button>
          <button type="button" id="openStockExplainBtn" class="btn btn-soft btn-block">📷 캡처 · 질문 쉬운 풀이</button>
        </div>
      ` : ""}

      ${state.loading && items.length === 0 ? `
        <section class="card center-state">
          <div class="spinner" aria-hidden="true"></div>
          <p class="overlay-desc">내 종목 시세를 확인하고 있어요…</p>
        </section>
      ` : items.length > 0 ? `
        <div class="stocks-card-list">
          ${items.map((item) => {
            const riskMeta = getRiskMeta(item.riskLevel);
            const changeCls = getChangeClass(item.changeRate);
            return `
              <button type="button" class="stock-card" data-stock-id="${escapeHtml(item.id)}">
                <div class="stock-card-top">
                  <div class="stock-name-wrap">
                    <p class="stock-name">${escapeHtml(item.name)}</p>
                    <span class="stock-meta">${escapeHtml(item.market)} · ${escapeHtml(item.ticker)}</span>
                  </div>
                  <div class="stock-price-wrap">
                    <span class="stock-price">${escapeHtml(formatStockPrice(item.price, item.currency, item.market))}</span>
                    <span class="stock-change ${changeCls}">${escapeHtml(formatChangeRate(item.changeRate))}</span>
                  </div>
                </div>
                <div class="stock-badges-row">
                  <span class="badge">${escapeHtml(item.group || "관심")}</span>
                  <span class="risk-badge ${riskMeta.className}">${riskMeta.emoji} ${escapeHtml(riskMeta.label)}</span>
                </div>
                ${item.oneLine ? `<p class="stock-oneline">${escapeHtml(item.oneLine)}</p>` : ""}
                ${item.memo ? `<p class="stock-memo-pill">📝 ${escapeHtml(item.memo)}</p>` : ""}
              </button>
            `;
          }).join("")}
        </div>
      ` : !isDemo ? `
        <section class="card center-state">
          <h3 class="stocks-heading">아직 담은 종목이 없어요</h3>
          <p class="overlay-desc">궁금한 종목을 검색하면 위험 신호가 있는지 5초 안에 먼저 알려 드려요.</p>
        </section>
      ` : ""}

      <p class="disclaimer-note">${escapeHtml(SAFETY_DISCLAIMER)}</p>
    `;

    root.querySelector("#stocksRefreshBtn")?.addEventListener("click", () => {
      loadOverview(true);
    });

    root.querySelector("#openStockSearchBtn")?.addEventListener("click", () => {
      openStockSearchModal(ctx, {
        onAdded: () => loadOverview(true),
      });
    });

    root.querySelector("#openStockExplainBtn")?.addEventListener("click", () => {
      openStockExplainModal(ctx);
    });

    root.querySelectorAll("[data-stock-id]").forEach((card) => {
      card.addEventListener("click", () => {
        const id = card.getAttribute("data-stock-id");
        const found = items.find((it) => it.id === id);
        if (found) openDetail(found);
      });
    });
  }

  function renderDetail(root, item) {
    const briefing = state.detailBriefing;
    const fallbackRisk = {
      level: item.riskLevel || "safe",
      label: getRiskMeta(item.riskLevel).label,
      badges: [],
      easyReasons: ["상세 안전 신호를 불러오고 있어요."],
      disclaimer: SAFETY_DISCLAIMER,
    };
    const riskObj = briefing?.risk || fallbackRisk;
    const changeCls = getChangeClass(item.changeRate);

    root.innerHTML = `
      <button type="button" id="backToStocksBtn" class="btn btn-ghost btn-block">← 종목 목록으로</button>

      <section class="card">
        <div class="stock-card-top">
          <div class="stock-name-wrap">
            <h2 class="term">${escapeHtml(item.name)}</h2>
            <span class="stock-meta">${escapeHtml(item.market)} · ${escapeHtml(item.ticker)}</span>
          </div>
          <div class="stock-price-wrap">
            <span class="stock-price">${escapeHtml(formatStockPrice(item.price, item.currency, item.market))}</span>
            <span class="stock-change ${changeCls}">${escapeHtml(formatChangeRate(item.changeRate))}</span>
          </div>
        </div>

        <div class="field">
          <span class="field-label">내 목록 구분</span>
          <div class="group-segment">
            <button type="button" class="seg-btn${item.group === "보유" ? " is-active" : ""}" data-detail-group="보유">보유 종목</button>
            <button type="button" class="seg-btn${item.group === "관심" ? " is-active" : ""}" data-detail-group="관심">관심 종목</button>
          </div>
        </div>

        ${renderRiskBoxHtml(riskObj, "안전 신호등")}
      </section>

      <section class="card" id="stockBriefingCard">
        <div class="stocks-summary-head">
          <h3 class="stocks-heading">📰 3줄 쉬운 브리핑</h3>
          <button type="button" id="refreshBriefingBtn" class="btn btn-soft stocks-refresh-btn" ${state.detailLoading ? "disabled" : ""}>
            ${state.detailLoading ? "불러오는 중…" : "🔄 브리핑 새로 받기"}
          </button>
        </div>

        ${briefing?.cachedAt ? `
          <p class="stocks-time">${escapeHtml(formatKstClock(briefing.cachedAt))}${briefing.fromCache ? " (저장된 브리핑)" : ""}</p>
        ` : ""}

        ${state.detailLoading && !briefing ? `
          <div class="center-state">
            <div class="spinner" aria-hidden="true"></div>
            <p class="overlay-desc">최근 3일 뉴스를 쉽게 정리하고 있어요…</p>
          </div>
        ` : state.detailError ? `
          <div class="banner is-warn" role="status">
            <p class="banner-text">${escapeHtml(state.detailError)}</p>
          </div>
        ` : briefing ? `
          <ul class="briefing-lines">
            ${(briefing.summary3Lines || []).map((line) => `<li>${escapeHtml(line)}</li>`).join("")}
          </ul>

          <button type="button" id="speakBriefingBtn" class="btn btn-soft btn-block">
            ${state.speaking ? "⏹ 읽기 멈추기" : "🔊 브리핑 읽어주기"}
          </button>

          ${Array.isArray(briefing.terms) && briefing.terms.length > 0 ? `
            <div class="terms-box">
              <p class="section-label">어려운 말 풀이</p>
              ${briefing.terms.map((t) => `<div class="term-item"><strong>${escapeHtml(t.word)}:</strong> ${escapeHtml(t.easy)}</div>`).join("")}
            </div>
          ` : ""}

          ${Array.isArray(briefing.news) && briefing.news.length > 0 ? `
            <div class="terms-box">
              <p class="section-label">참고 뉴스 제목 (최근 3일)</p>
              <div class="list-stack">
                ${briefing.news.slice(0, 5).map((n) => {
                  const safeLink = typeof n.link === "string" && /^https?:\/\//i.test(n.link) ? n.link : "";
                  return safeLink
                    ? `<a class="news-link" href="${escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer">${escapeHtml(n.title)}${n.source ? ` (${escapeHtml(n.source)})` : ""}</a>`
                    : `<div class="term-item">${escapeHtml(n.title)}${n.source ? ` (${escapeHtml(n.source)})` : ""}</div>`;
                }).join("")}
              </div>
            </div>
          ` : ""}
        ` : ""}
      </section>

      <section class="card">
        <div class="field">
          <label class="field-label" for="stockMemoInput">📝 내 한 줄 메모</label>
          <input id="stockMemoInput" type="text" class="input" maxlength="200" value="${escapeHtml(state.memoDraft)}" placeholder="예: 배당일 확인 / 딸과 상의 후 결정" />
        </div>
        <button type="button" id="saveStockMemoBtn" class="btn btn-primary btn-block">💾 메모 저장</button>
        <button type="button" id="removeStockBtn" class="btn btn-danger btn-block">목록에서 빼기</button>
      </section>
    `;

    root.querySelector("#backToStocksBtn")?.addEventListener("click", closeDetail);

    root.querySelector("#refreshBriefingBtn")?.addEventListener("click", () => {
      loadDetailBriefing(item, true);
    });

    root.querySelectorAll("[data-detail-group]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const nextGroup = btn.getAttribute("data-detail-group");
        if (!nextGroup || nextGroup === item.group) return;
        await ctx.lock.run(`stock-group:${item.id}`, async () => {
          try {
            await ctx.api.updateStockItem(item.id, { group: nextGroup });
            state.overview.items = state.overview.items.map((it) =>
              it.id === item.id ? { ...it, group: nextGroup } : it
            );
            writeOverviewCache(state.overview);
            ctx.toast(`'${nextGroup} 종목'으로 바꿨어요`);
            render();
          } catch (err) {
            ctx.toast(toFriendlyMessage(err), { tone: "danger" });
          }
        });
      });
    });

    root.querySelector("#speakBriefingBtn")?.addEventListener("click", () => {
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
        `${item.name} 브리핑입니다.`,
        ...(briefing?.summary3Lines || []),
      ]
        .filter(Boolean)
        .join(" ");
      state.speaking = ctx.tts.speak(script, {
        lang: "ko-KR",
        onEnd: () => {
          state.speaking = false;
          if (!state.unmounted && state.selectedId === item.id) render();
        },
      });
      render();
    });

    const memoInput = root.querySelector("#stockMemoInput");
    memoInput?.addEventListener("input", (e) => {
      state.memoDraft = e.target.value;
    });

    const saveMemoBtn = root.querySelector("#saveStockMemoBtn");
    saveMemoBtn?.addEventListener("click", async () => {
      await ctx.lock.run(`stock-memo:${item.id}`, () =>
        withButtonLock(saveMemoBtn, async () => {
          try {
            const cleanMemo = state.memoDraft.trim();
            await ctx.api.updateStockItem(item.id, { memo: cleanMemo });
            state.overview.items = state.overview.items.map((it) =>
              it.id === item.id ? { ...it, memo: cleanMemo } : it
            );
            writeOverviewCache(state.overview);
            ctx.toast("메모를 저장했어요 😊");
          } catch (err) {
            ctx.toast(toFriendlyMessage(err), { tone: "danger" });
          }
        }, { busyText: "저장 중…" })
      );
    });

    root.querySelector("#removeStockBtn")?.addEventListener("click", () => {
      openConfirmDeleteModal(ctx, item.name, async () => {
        try {
          await ctx.api.deleteStockItem(item.id);
          state.overview.items = state.overview.items.filter((it) => it.id !== item.id);
          writeOverviewCache(state.overview);
          ctx.toast("목록에서 뺐어요");
          closeDetail();
          return true;
        } catch (err) {
          ctx.toast(toFriendlyMessage(err), { tone: "danger" });
          return false;
        }
      });
    });
  }

  function render() {
    if (!state.container || state.unmounted) return;
    if (state.selectedId) {
      const item = (state.overview?.items || []).find((it) => it.id === state.selectedId);
      if (item) {
        renderDetail(state.container, item);
        return;
      }
      state.selectedId = null;
    }
    renderMain(state.container);
  }

  return {
    mount(container) {
      state.container = container;
      state.unmounted = false;
      if (!state.loaded) {
        loadOverview(false);
      } else {
        render();
      }
    },

    update() {
      render();
    },

    unmount() {
      state.unmounted = true;
      state.abortController?.abort();
      ctx.tts?.stop?.();
      if (state.container) {
        state.container.innerHTML = "";
      }
      state.container = null;
    },
  };
}
