import { renderWordHighlightHtml } from "../tts.js";
import { escapeHtml } from "../ui.js";

const MAX_LIST_RENDER = 200;

function getMasteryBadgeClass(mastery = "") {
  if (mastery.includes("완료")) return "badge is-done";
  if (mastery.includes("복습")) return "badge is-progress";
  return "badge";
}

/**
 * Renders the searchable/scrollable expression collection sorted newest-first.
 */
export function renderEnglishList(container, { items = [], tts, toast, onGoAdd }) {
  if (!container) return;

  if (!items.length) {
    container.innerHTML = `
      <section class="card center-state">
        <h2 class="term">아직 담은 표현이 없어요</h2>
        <p class="overlay-desc">새 표현을 담으면 여기에서 언제든 다시 찾아볼 수 있어요.</p>
        <button type="button" id="listGoAddBtn" class="btn btn-primary btn-block">＋ 새 표현 담기</button>
      </section>
    `;
    container.querySelector("#listGoAddBtn")?.addEventListener("click", () => onGoAdd?.());
    return;
  }

  const sorted = items
    .slice()
    .sort((a, b) => String(b.createdTime || "").localeCompare(String(a.createdTime || "")))
    .slice(0, MAX_LIST_RENDER);

  const countLine = items.length > MAX_LIST_RENDER
    ? `전체 ${items.length}개 중 최근 ${MAX_LIST_RENDER}개`
    : `전체 ${items.length}개 표현`;

  container.innerHTML = `
    <div class="meta-line">
      <span>${escapeHtml(countLine)}</span>
      <span>카드를 누르면 예문이 열려요</span>
    </div>
    <div class="list-stack" id="englishListStack">
      ${sorted
        .map((item) => {
          const mastery = item.mastery || "새 표현";
          return `
            <article class="list-card" data-item-id="${escapeHtml(item.id)}">
              <div class="list-card-head">
                <button type="button" class="list-card-toggle" aria-expanded="false">
                  <span class="list-term" lang="en">${escapeHtml(item.term)}</span>
                  <span class="list-meaning">${escapeHtml(item.meaning)}</span>
                </button>
                <button type="button" class="list-tts-btn" data-tts-id="${escapeHtml(item.id)}" aria-label="표현 듣기">🔊</button>
              </div>
              <div class="meta-line">
                <span class="badge">${escapeHtml(item.unit || "일상 표현")}</span>
                <span class="${getMasteryBadgeClass(mastery)}">${escapeHtml(mastery)}</span>
              </div>
              <div class="list-details" hidden>
                ${item.nuance ? `<p class="nuance">${escapeHtml(item.nuance)}</p>` : ""}
                ${item.example ? `
                  <p class="example" lang="en">${renderWordHighlightHtml(item.example, escapeHtml)}</p>
                  <div class="btn-row">
                    <button type="button" class="btn btn-soft" data-list-example-tts="${escapeHtml(item.id)}">🔊 예문 듣기</button>
                    <button type="button" class="btn btn-soft" data-list-words-tts="${escapeHtml(item.id)}" aria-pressed="false">🐢 한 단어씩</button>
                  </div>
                ` : ""}
                ${item.exampleKo ? `<p class="example-ko">${escapeHtml(item.exampleKo)}</p>` : ""}
                ${!item.nuance && !item.example && !item.exampleKo ? `<p class="nuance">추가 설명이 없어요.</p>` : ""}
              </div>
            </article>
          `;
        })
        .join("")}
    </div>
  `;

  const byId = new Map(sorted.map((it) => [it.id, it]));
  const stack = container.querySelector("#englishListStack");
  let activeWordsItemId = null;

  stack?.addEventListener("click", (e) => {
    const ttsBtn = e.target.closest("[data-tts-id]");
    if (ttsBtn) {
      const target = byId.get(ttsBtn.getAttribute("data-tts-id"));
      if (target && !tts?.speak?.(target.term)) {
        toast?.("이 화면에서는 소리가 안 나와요. 크롬이나 사파리로 열어 주세요.", { tone: "warn" });
      }
      return;
    }

    const exTtsBtn = e.target.closest("[data-list-example-tts]");
    if (exTtsBtn) {
      const target = byId.get(exTtsBtn.getAttribute("data-list-example-tts"));
      if (target && !tts?.speak?.(target.example)) {
        toast?.("이 화면에서는 소리가 안 나와요. 크롬이나 사파리로 열어 주세요.", { tone: "warn" });
      }
      return;
    }

    const wordsBtn = e.target.closest("[data-list-words-tts]");
    if (wordsBtn) {
      const itemId = wordsBtn.getAttribute("data-list-words-tts");
      const target = byId.get(itemId);
      if (!target?.example) return;

      if (activeWordsItemId === itemId && tts?.isWordByWordPlaying?.()) {
        tts.stop();
        return;
      }

      const card = wordsBtn.closest(".list-card");
      const exampleEl = card?.querySelector(".example");

      const clearCardHighlights = () => {
        exampleEl?.querySelectorAll(".is-active-word").forEach((el) => el.classList.remove("is-active-word"));
      };

      const resetBtnUi = () => {
        clearCardHighlights();
        if (activeWordsItemId === itemId) activeWordsItemId = null;
        wordsBtn.setAttribute("aria-pressed", "false");
        wordsBtn.classList.remove("is-speaking");
        wordsBtn.textContent = "🐢 한 단어씩";
      };

      activeWordsItemId = itemId;
      wordsBtn.setAttribute("aria-pressed", "true");
      wordsBtn.classList.add("is-speaking");
      wordsBtn.textContent = "⏹ 멈추기";

      const ok = tts?.speakWordByWord?.(target.example, {
        onWordStart: (idx) => {
          clearCardHighlights();
          exampleEl?.querySelector(`[data-word-idx="${idx}"]`)?.classList.add("is-active-word");
        },
        onDone: resetBtnUi,
        onStop: resetBtnUi,
      });

      if (!ok) {
        resetBtnUi();
        toast?.("이 화면에서는 소리가 안 나와요. 크롬이나 사파리로 열어 주세요.", { tone: "warn" });
      }
      return;
    }

    const toggleBtn = e.target.closest(".list-card-toggle");
    if (toggleBtn) {
      const card = toggleBtn.closest(".list-card");
      const details = card?.querySelector(".list-details");
      if (!details) return;
      const expanded = toggleBtn.getAttribute("aria-expanded") === "true";
      if (expanded && card?.getAttribute("data-item-id") === activeWordsItemId) {
        tts?.stop?.();
      }
      toggleBtn.setAttribute("aria-expanded", String(!expanded));
      details.hidden = expanded;
    }
  });
}
