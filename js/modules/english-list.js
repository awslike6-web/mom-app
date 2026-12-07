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
                ${item.example ? `<p class="example" lang="en">${escapeHtml(item.example)}</p>` : ""}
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

  stack?.addEventListener("click", (e) => {
    const ttsBtn = e.target.closest("[data-tts-id]");
    if (ttsBtn) {
      const target = byId.get(ttsBtn.getAttribute("data-tts-id"));
      if (target && !tts?.speak?.(target.term)) {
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
      toggleBtn.setAttribute("aria-expanded", String(!expanded));
      details.hidden = expanded;
    }
  });
}
