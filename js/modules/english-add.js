import { toFriendlyMessage } from "../api.js";
import { CONFIG } from "../config.js";
import { compressImageFile } from "../image.js";
import { escapeHtml, withButtonLock } from "../ui.js";

/**
 * Mounts the 3-step capture/paste/manual expression addition flow.
 */
export function mountEnglishAdd(container, { data, lock, toast, onSaved, onGoToday }) {
  if (!container) return;

  const state = {
    step: "input", // "input" | "analyzing" | "review" | "saved"
    image: null,
    text: "",
    showManual: false,
    manual: { term: "", meaning: "", example: "", exampleKo: "" },
    candidates: [],
    savedSummary: { createdCount: 0, deduplicatedCount: 0 },
    errorText: "",
    abortController: null,
  };

  function resetAll() {
    state.abortController?.abort();
    state.step = "input";
    state.image = null;
    state.text = "";
    state.showManual = false;
    state.manual = { term: "", meaning: "", example: "", exampleKo: "" };
    state.candidates = [];
    state.errorText = "";
    state.abortController = null;
    render();
  }

  async function handleFilePicked(file) {
    if (!file) return;
    try {
      state.image = await compressImageFile(file);
      state.errorText = "";
      render();
    } catch (err) {
      toast?.(err?.userMessage || "사진을 불러오지 못했어요. 다시 골라 주세요.", { tone: "warn" });
    }
  }

  async function runAnalyze() {
    if (!state.image && !state.text.trim()) return;

    await lock.run("analyze", async () => {
      const controller = new AbortController();
      state.abortController = controller;
      state.step = "analyzing";
      state.errorText = "";
      render();

      try {
        const res = await data.analyze(
          {
            text: state.text.trim() || undefined,
            imageBase64: state.image?.base64 || undefined,
            mimeType: state.image?.mimeType || undefined,
          },
          { signal: controller.signal }
        );

        if (controller.signal.aborted) return;

        const items = Array.isArray(res?.items) ? res.items : [];
        if (items.length === 0) {
          state.step = "input";
          state.errorText = "영어 표현을 찾지 못했어요. 다른 사진이나 글로 다시 해 볼까요?";
          render();
          return;
        }

        state.candidates = items.map((it) => ({
          checked: true,
          term: it.term || "",
          meaning: it.meaning || "",
          nuance: it.nuance || "",
          example: it.example || "",
          exampleKo: it.exampleKo || "",
          unit: it.unit || (state.image ? "캡처 분석" : "제미나이 회화"),
          source: it.source || (state.image ? "화면 캡처" : "텍스트 복붙"),
        }));
        state.step = "review";
        render();
      } catch (err) {
        if (controller.signal.aborted || err?.code === "aborted") {
          state.step = "input";
          render();
          return;
        }
        state.step = "input";
        state.errorText = toFriendlyMessage(err);
        if (err?.code === "demo") {
          state.showManual = true;
        }
        render();
      } finally {
        state.abortController = null;
      }
    });
  }

  function renderInputStep() {
    const canAnalyze = Boolean(state.image || state.text.trim());

    container.innerHTML = `
      <section class="card">
        <h2 class="overlay-title">새 표현 담기</h2>
        <p class="overlay-desc">영어 화면 캡처를 올리거나, 영어가 들어간 글을 붙여 넣으면 AI가 알아서 정리해 드려요.</p>

        ${state.errorText ? `
          <div class="banner is-warn" role="status">
            <p class="banner-text">${escapeHtml(state.errorText)}</p>
          </div>
        ` : ""}

        <input id="captureFileInput" type="file" accept="image/*" hidden />
        <button type="button" id="pickPhotoBtn" class="btn btn-soft btn-block">📷 사진(캡처) 고르기</button>

        ${state.image ? `
          <div class="thumb-wrap">
            <img src="${escapeHtml(state.image.previewUrl)}" alt="선택한 사진 미리보기" class="thumb" />
            <button type="button" id="clearPhotoBtn" class="btn btn-ghost">사진 지우기</button>
          </div>
        ` : ""}

        <div class="field">
          <label class="field-label" for="pasteTextInput">영어 글 붙여넣기</label>
          <textarea id="pasteTextInput" class="textarea" maxlength="${CONFIG.TEXT_MAX}" placeholder="여기에 영어 문장이나 대화 내용을 붙여 넣으세요.">${escapeHtml(state.text)}</textarea>
        </div>

        <button type="button" id="analyzeBtn" class="btn btn-primary btn-block" ${canAnalyze ? "" : "disabled"}>🔍 AI로 분석하기</button>

        <button type="button" id="toggleManualBtn" class="btn btn-ghost btn-block">
          ${state.showManual ? "✏️ 직접 입력 접기" : "✏️ 직접 입력하기"}
        </button>

        ${state.showManual ? `
          <div class="card" id="manualFormBox">
            <div class="field">
              <label class="field-label" for="manualTerm">영어 표현 (필수)</label>
              <input id="manualTerm" type="text" class="input" value="${escapeHtml(state.manual.term)}" placeholder="예: Take your time." />
            </div>
            <div class="field">
              <label class="field-label" for="manualMeaning">핵심 뜻 (필수)</label>
              <input id="manualMeaning" type="text" class="input" value="${escapeHtml(state.manual.meaning)}" placeholder="예: 천천히 하세요." />
            </div>
            <div class="field">
              <label class="field-label" for="manualExample">예문 (선택)</label>
              <input id="manualExample" type="text" class="input" value="${escapeHtml(state.manual.example)}" placeholder="예: No rush, take your time." />
            </div>
            <div class="field">
              <label class="field-label" for="manualExampleKo">예문 해석 (선택)</label>
              <input id="manualExampleKo" type="text" class="input" value="${escapeHtml(state.manual.exampleKo)}" placeholder="예: 급하지 않으니 천천히 하세요." />
            </div>
            <button type="button" id="manualQueueBtn" class="btn btn-primary btn-block">확인 목록에 넣기</button>
          </div>
        ` : ""}
      </section>
    `;

    const fileInput = container.querySelector("#captureFileInput");
    const analyzeBtn = container.querySelector("#analyzeBtn");
    const textArea = container.querySelector("#pasteTextInput");

    container.querySelector("#pickPhotoBtn")?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", (e) => {
      const file = e.target?.files?.[0];
      if (file) handleFilePicked(file);
    });

    container.querySelector("#clearPhotoBtn")?.addEventListener("click", () => {
      state.image = null;
      render();
    });

    textArea?.addEventListener("input", (e) => {
      state.text = e.target.value;
      if (analyzeBtn) {
        analyzeBtn.disabled = !state.image && !state.text.trim();
      }
    });

    textArea?.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of items) {
        if (it.type?.startsWith("image/")) {
          const file = it.getAsFile();
          if (file) {
            e.preventDefault();
            handleFilePicked(file);
            break;
          }
        }
      }
    });

    analyzeBtn?.addEventListener("click", runAnalyze);
    container.querySelector("#toggleManualBtn")?.addEventListener("click", () => {
      state.showManual = !state.showManual;
      render();
    });

    if (state.showManual) {
      container.querySelector("#manualTerm")?.addEventListener("input", (e) => { state.manual.term = e.target.value; });
      container.querySelector("#manualMeaning")?.addEventListener("input", (e) => { state.manual.meaning = e.target.value; });
      container.querySelector("#manualExample")?.addEventListener("input", (e) => { state.manual.example = e.target.value; });
      container.querySelector("#manualExampleKo")?.addEventListener("input", (e) => { state.manual.exampleKo = e.target.value; });

      container.querySelector("#manualQueueBtn")?.addEventListener("click", () => {
        const term = state.manual.term.trim();
        const meaning = state.manual.meaning.trim();
        if (!term || !meaning) {
          toast?.("영어 표현과 핵심 뜻을 모두 적어 주세요.", { tone: "warn" });
          return;
        }
        state.candidates = [
          {
            checked: true,
            term,
            meaning,
            nuance: "",
            example: state.manual.example.trim(),
            exampleKo: state.manual.exampleKo.trim(),
            unit: "직접 추가",
            source: "직접 추가",
          },
        ];
        state.step = "review";
        render();
      });
    }
  }

  function renderAnalyzingStep() {
    container.innerHTML = `
      <section class="card center-state">
        <div class="spinner" aria-hidden="true"></div>
        <h2 class="overlay-title">AI가 표현을 찾고 있어요…</h2>
        <p class="overlay-desc">사진이나 글 길이에 따라 최대 30초쯤 걸릴 수 있어요.</p>
        <button type="button" id="cancelAnalyzeBtn" class="btn btn-ghost btn-block">그만하기</button>
      </section>
    `;
    container.querySelector("#cancelAnalyzeBtn")?.addEventListener("click", () => {
      state.abortController?.abort("aborted");
      state.step = "input";
      render();
    });
  }

  function renderReviewStep() {
    const selectedCount = state.candidates.filter((c) => c.checked && c.term.trim() && c.meaning.trim()).length;

    container.innerHTML = `
      <section class="card">
        <h2 class="overlay-title">저장할 표현을 확인해 주세요</h2>
        <p class="overlay-desc">필요한 표현만 체크하고, 뜻이나 글자는 바로 고칠 수 있어요.</p>

        <div class="list-stack">
          ${state.candidates
            .map((cand, idx) => `
              <div class="candidate" data-cand-idx="${idx}">
                <label class="candidate-check">
                  <input type="checkbox" data-cand-check="${idx}" ${cand.checked ? "checked" : ""} />
                  <span>이 표현 저장하기</span>
                </label>
                <div class="field">
                  <label class="field-label" for="candTerm${idx}">영어 표현</label>
                  <input id="candTerm${idx}" type="text" class="input" data-cand-term="${idx}" value="${escapeHtml(cand.term)}" />
                </div>
                <div class="field">
                  <label class="field-label" for="candMeaning${idx}">핵심 뜻</label>
                  <input id="candMeaning${idx}" type="text" class="input" data-cand-meaning="${idx}" value="${escapeHtml(cand.meaning)}" />
                </div>
                ${cand.example ? `<p class="example" lang="en">${escapeHtml(cand.example)}</p>` : ""}
                ${cand.exampleKo ? `<p class="example-ko">${escapeHtml(cand.exampleKo)}</p>` : ""}
                <span class="badge">${escapeHtml(cand.unit)}</span>
              </div>
            `)
            .join("")}
        </div>

        <button type="button" id="saveCandidatesBtn" class="btn btn-primary btn-block" ${selectedCount > 0 ? "" : "disabled"}>
          📥 저장하기 (${selectedCount}개)
        </button>
        <button type="button" id="restartAddBtn" class="btn btn-ghost btn-block">처음부터 다시</button>
      </section>
    `;

    const saveBtn = container.querySelector("#saveCandidatesBtn");
    const syncSaveCount = () => {
      const count = state.candidates.filter((c) => c.checked && c.term.trim() && c.meaning.trim()).length;
      if (saveBtn) {
        saveBtn.disabled = count === 0;
        saveBtn.textContent = `📥 저장하기 (${count}개)`;
      }
    };

    container.querySelectorAll("[data-cand-check]").forEach((el) => {
      el.addEventListener("change", () => {
        const idx = Number(el.getAttribute("data-cand-check"));
        state.candidates[idx].checked = Boolean(el.checked);
        syncSaveCount();
      });
    });

    container.querySelectorAll("[data-cand-term]").forEach((el) => {
      el.addEventListener("input", () => {
        const idx = Number(el.getAttribute("data-cand-term"));
        state.candidates[idx].term = el.value;
        syncSaveCount();
      });
    });

    container.querySelectorAll("[data-cand-meaning]").forEach((el) => {
      el.addEventListener("input", () => {
        const idx = Number(el.getAttribute("data-cand-meaning"));
        state.candidates[idx].meaning = el.value;
        syncSaveCount();
      });
    });

    container.querySelector("#restartAddBtn")?.addEventListener("click", resetAll);

    saveBtn?.addEventListener("click", async () => {
      const selected = state.candidates
        .filter((c) => c.checked && c.term.trim() && c.meaning.trim())
        .map((c) => ({
          term: c.term.trim(),
          meaning: c.meaning.trim(),
          nuance: c.nuance,
          example: c.example,
          exampleKo: c.exampleKo,
          unit: c.unit,
          source: c.source,
        }));
      if (selected.length === 0) return;

      await lock.run("save", () =>
        withButtonLock(saveBtn, async () => {
          try {
            const res = await data.saveItems(selected);
            const createdCount = res?.createdCount || 0;
            const dedupCount = res?.deduplicatedCount || 0;
            state.savedSummary = { createdCount, deduplicatedCount: dedupCount };
            state.step = "saved";

            const msg = dedupCount > 0
              ? `${createdCount}개 저장했어요 · 이미 있던 표현 ${dedupCount}개`
              : `${createdCount}개 저장했어요`;
            toast?.(msg);
            render();
            await onSaved?.();
          } catch (err) {
            toast?.(toFriendlyMessage(err), { tone: "danger" });
          }
        }, { busyText: "저장하고 있어요…" })
      );
    });
  }

  function renderSavedStep() {
    const { createdCount, deduplicatedCount } = state.savedSummary;
    const summaryText = deduplicatedCount > 0
      ? `${createdCount}개 새로 저장했고, 이미 있던 표현 ${deduplicatedCount}개는 건너뛰었어요.`
      : `${createdCount}개 표현을 저장했어요.`;

    container.innerHTML = `
      <section class="card center-state">
        <h2 class="term">저장 완료 ✓</h2>
        <p class="overlay-desc">${escapeHtml(summaryText)}</p>
        <button type="button" class="btn btn-success btn-block" disabled>저장 완료 ✓</button>
        <button type="button" id="savedGoTodayBtn" class="btn btn-primary btn-block">오늘의 복습 하러 가기</button>
        <button type="button" id="savedAddMoreBtn" class="btn btn-soft btn-block">또 담기</button>
      </section>
    `;

    container.querySelector("#savedGoTodayBtn")?.addEventListener("click", () => onGoToday?.());
    container.querySelector("#savedAddMoreBtn")?.addEventListener("click", resetAll);
  }

  function render() {
    if (state.step === "analyzing") renderAnalyzingStep();
    else if (state.step === "review") renderReviewStep();
    else if (state.step === "saved") renderSavedStep();
    else renderInputStep();
  }

  render();
}
