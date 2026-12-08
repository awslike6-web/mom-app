import { toFriendlyMessage } from "../api.js";
import {
  answerSession,
  buildTodayDeck,
  createSession,
  currentId,
  getKstDateString,
  isSessionDone,
} from "../srs.js";
import { escapeHtml, withButtonLock } from "../ui.js";
import { renderWordHighlightHtml } from "../tts.js";
import { mountEnglishAdd } from "./english-add.js";
import { renderEnglishList } from "./english-list.js";

function renderSubNav(activeSub) {
  const tabs = [
    { sub: "today", label: "오늘의 복습" },
    { sub: "list", label: "표현 모음" },
    { sub: "add", label: "＋ 새 표현 담기" },
  ];
  return `
    <div class="segmented" role="tablist" aria-label="영어 메뉴">
      ${tabs
        .map((t) => {
          const active = t.sub === activeSub;
          return `<button type="button" role="tab" aria-selected="${active}" class="seg-btn${active ? " is-active" : ""}" data-sub="${t.sub}">${escapeHtml(t.label)}</button>`;
        })
        .join("")}
    </div>
  `;
}

function getMasteryBadgeClass(mastery = "") {
  if (mastery.includes("완료")) return "badge is-done";
  if (mastery.includes("복습")) return "badge is-progress";
  return "badge";
}

/**
 * Creates the English learning tab module (today review, list, and add flow).
 */
export function createEnglishModule(ctx) {
  const state = {
    items: [],
    source: "demo",
    authError: false,
    loaded: false,
    loading: false,
    route: { tab: "english", sub: "today" },
    deckMeta: null,
    session: null,
    revealed: false,
    container: null,
    unmounted: false,
  };

  function prepareTodayDeck() {
    const today = getKstDateString();
    state.deckMeta = buildTodayDeck(state.items, today, ctx.config.dailyLimit);
    state.session = createSession(state.deckMeta.deck);
    state.revealed = false;
  }

  async function loadItems(preserveDeck = false) {
    state.loading = true;
    render();
    try {
      const res = await ctx.data.loadItems();
      if (state.unmounted) return;
      state.items = Array.isArray(res.items) ? res.items : [];
      state.source = res.source;
      state.authError = Boolean(res.authError);
      state.loaded = true;
      if (!preserveDeck || !state.session) {
        prepareTodayDeck();
      }
      ctx.onItemsSync?.().catch(() => {});
    } catch (err) {
      if (!state.unmounted) {
        ctx.toast(toFriendlyMessage(err), { tone: "danger" });
      }
    } finally {
      state.loading = false;
      if (!state.unmounted) render();
    }
  }

  function bindSubNav(root) {
    root.querySelectorAll("[data-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sub = btn.getAttribute("data-sub") || "today";
        ctx.navigate("english", sub);
      });
    });
  }

  function renderToday(stage) {
    if (state.items.length === 0) {
      stage.innerHTML = `
        <section class="card center-state">
          <h2 class="term">아직 담은 표현이 없어요</h2>
          <p class="overlay-desc">사진을 올리거나 영어 문장을 붙여 넣어 첫 번째 표현을 담아 보세요.</p>
          <button type="button" id="emptyGoAddBtn" class="btn btn-primary btn-block">＋ 새 표현 담기</button>
        </section>
      `;
      stage.querySelector("#emptyGoAddBtn")?.addEventListener("click", () => {
        ctx.navigate("english", "add");
      });
      return;
    }

    if (!state.deckMeta || !state.session) {
      prepareTodayDeck();
    }

    if (isSessionDone(state.session)) {
      const hasDeck = (state.deckMeta?.deck?.length || 0) > 0;
      const doneSummary = hasDeck
        ? `오늘 ${state.session.knownCount}개 알아요 · 다시 보기 ${state.session.againCount}개`
        : "오늘 복습할 표현을 이미 다 마쳤어요.";

      stage.innerHTML = `
        <section class="card center-state">
          <h2 class="term">오늘 복습을 다 마쳤어요! 👏</h2>
          <p class="overlay-desc">${escapeHtml(doneSummary)}</p>
          <div class="btn-stack btn-block">
            <button type="button" id="doneListBtn" class="btn btn-soft btn-block">표현 모음 보기</button>
            <button type="button" id="doneAddBtn" class="btn btn-primary btn-block">＋ 새 표현 담기</button>
          </div>
        </section>
      `;
      stage.querySelector("#doneListBtn")?.addEventListener("click", () => ctx.navigate("english", "list"));
      stage.querySelector("#doneAddBtn")?.addEventListener("click", () => ctx.navigate("english", "add"));
      return;
    }

    const activeId = currentId(state.session);
    const item = state.items.find((it) => it.id === activeId);
    if (!item) {
      prepareTodayDeck();
      renderToday(stage);
      return;
    }

    const meta = state.deckMeta;
    const masteryText = item.mastery || "새 표현";

    stage.innerHTML = `
      <div class="meta-line">
        <span>오늘 ${meta.deck.length}개 · 복습 ${meta.dueCount} · 새 표현 ${meta.newCount}</span>
        <span>남은 카드 ${state.session.queue.length}개</span>
      </div>

      <article class="card">
        <div class="meta-line">
          <span class="badge">${escapeHtml(item.unit || "일상 표현")}</span>
          <span class="${getMasteryBadgeClass(masteryText)}">${escapeHtml(masteryText)}</span>
        </div>

        <p class="term" lang="en">${escapeHtml(item.term)}</p>

        ${item.example ? `
          <div class="example-box">
            <p class="section-label">예문</p>
            <p class="example" id="todayExampleText" lang="en">${renderWordHighlightHtml(item.example, escapeHtml)}</p>
          </div>
        ` : ""}

        <div class="btn-row">
          <button type="button" id="speakTermBtn" class="btn btn-soft">🔊 표현 듣기</button>
          ${item.example ? `
            <button type="button" id="speakExampleBtn" class="btn btn-soft">🔊 예문 듣기</button>
            <button type="button" id="speakSlowWordsBtn" class="btn btn-soft" aria-pressed="false">🐢 한 단어씩</button>
          ` : ""}
        </div>

        ${!state.revealed ? `
          <button type="button" id="revealBtn" class="btn btn-primary btn-block">뜻 보기</button>
        ` : `
          <div class="meaning-box">
            <p class="section-label">핵심 뜻</p>
            <p class="meaning">${escapeHtml(item.meaning)}</p>
            ${item.nuance ? `<p class="nuance">${escapeHtml(item.nuance)}</p>` : ""}
            ${item.exampleKo ? `<p class="example-ko">예문 뜻: ${escapeHtml(item.exampleKo)}</p>` : ""}
          </div>

          <div class="btn-row">
            <button type="button" id="knowBtn" class="btn btn-success">😊 알아요</button>
            <button type="button" id="againBtn" class="btn btn-ghost">🔁 한 번 더 볼래요</button>
          </div>
        `}
      </article>
    `;

    const exampleEl = stage.querySelector("#todayExampleText");
    const slowWordsBtn = stage.querySelector("#speakSlowWordsBtn");

    function clearWordHighlights() {
      exampleEl?.querySelectorAll(".is-active-word").forEach((el) => el.classList.remove("is-active-word"));
    }

    function resetSlowWordsUi() {
      clearWordHighlights();
      if (slowWordsBtn) {
        slowWordsBtn.setAttribute("aria-pressed", "false");
        slowWordsBtn.classList.remove("is-speaking");
        slowWordsBtn.textContent = "🐢 한 단어씩";
      }
    }

    function highlightWord(idx) {
      clearWordHighlights();
      exampleEl?.querySelector(`[data-word-idx="${idx}"]`)?.classList.add("is-active-word");
    }

    stage.querySelector("#speakTermBtn")?.addEventListener("click", () => {
      if (!ctx.tts.speak(item.term)) {
        ctx.toast("이 화면에서는 소리가 안 나와요. 크롬이나 사파리로 열어 주세요.", { tone: "warn" });
      }
    });

    stage.querySelector("#speakExampleBtn")?.addEventListener("click", () => {
      if (!ctx.tts.speak(item.example)) {
        ctx.toast("이 화면에서는 소리가 안 나와요. 크롬이나 사파리로 열어 주세요.", { tone: "warn" });
      }
    });

    slowWordsBtn?.addEventListener("click", () => {
      if (ctx.tts.isWordByWordPlaying?.()) {
        ctx.tts.stop();
        return;
      }
      slowWordsBtn.setAttribute("aria-pressed", "true");
      slowWordsBtn.classList.add("is-speaking");
      slowWordsBtn.textContent = "⏹ 멈추기";
      const ok = ctx.tts.speakWordByWord(item.example, {
        onWordStart: highlightWord,
        onDone: resetSlowWordsUi,
        onStop: resetSlowWordsUi,
      });
      if (!ok) {
        resetSlowWordsUi();
        ctx.toast("이 화면에서는 소리가 안 나와요. 크롬이나 사파리로 열어 주세요.", { tone: "warn" });
      }
    });

    stage.querySelector("#revealBtn")?.addEventListener("click", () => {
      ctx.tts?.stop?.();
      state.revealed = true;
      renderToday(stage);
    });

    const knowBtn = stage.querySelector("#knowBtn");
    const againBtn = stage.querySelector("#againBtn");

    async function handleAnswer(outcome) {
      ctx.tts?.stop?.();
      await ctx.lock.run(`review:${item.id}`, () =>
        withButtonLock([knowBtn, againBtn], async () => {
          try {
            const res = await ctx.data.recordReview(item, outcome);
            if (res?.item) {
              state.items = state.items.map((it) => (it.id === item.id ? res.item : it));
            }
            state.session = answerSession(state.session, item.id, outcome);
            state.revealed = false;

            if (res?.queued) {
              ctx.toast("인터넷이 약해서 나중에 저장할게요", { tone: "warn" });
            } else if (res?.alreadyReviewedToday) {
              ctx.toast("오늘은 이미 복습했어요");
            }
            renderToday(stage);
          } catch (err) {
            ctx.toast(toFriendlyMessage(err), { tone: "danger" });
          }
        })
      );
    }

    knowBtn?.addEventListener("click", () => handleAnswer("know"));
    againBtn?.addEventListener("click", () => handleAnswer("again"));
  }

  function render() {
    if (!state.container) return;
    const sub = state.route?.sub || "today";
    state.container.innerHTML = `
      ${renderSubNav(sub)}
      <div id="englishSubStage" class="btn-stack"></div>
    `;
    bindSubNav(state.container);

    const subStage = state.container.querySelector("#englishSubStage");
    if (!subStage) return;

    if (state.loading && !state.loaded) {
      subStage.innerHTML = `
        <section class="card center-state">
          <div class="spinner" aria-hidden="true"></div>
          <p class="overlay-desc">불러오는 중이에요…</p>
        </section>
      `;
      return;
    }

    if (sub === "list") {
      renderEnglishList(subStage, {
        items: state.items,
        tts: ctx.tts,
        toast: ctx.toast,
        onGoAdd: () => ctx.navigate("english", "add"),
      });
      return;
    }

    if (sub === "add") {
      mountEnglishAdd(subStage, {
        data: ctx.data,
        lock: ctx.lock,
        toast: ctx.toast,
        onSaved: async () => {
          await loadItems(false);
        },
        onGoToday: () => ctx.navigate("english", "today"),
      });
      return;
    }

    renderToday(subStage);
  }

  return {
    mount(container, route) {
      state.container = container;
      state.unmounted = false;
      state.route = route || { tab: "english", sub: "today" };
      if (!state.loaded) {
        loadItems(false);
      } else {
        render();
      }
    },

    update(route) {
      ctx.tts?.stop?.();
      state.route = route || { tab: "english", sub: "today" };
      render();
    },

    unmount() {
      state.unmounted = true;
      ctx.tts?.stop?.();
      if (state.container) {
        state.container.innerHTML = "";
      }
      state.container = null;
    },
  };
}
