import { toFriendlyMessage } from "../api.js";
import { CONFIG } from "../config.js";
import { compressImageFile } from "../image.js";
import { getKstDateString } from "../srs.js";
import { escapeHtml, withButtonLock } from "../ui.js";
import {
  FARM_ACTIONS,
  formatFarmDateLabel,
  openConfirmDeleteLogModal,
  openCropGuideModal,
  openCropManagerModal,
  openPhotoViewerModal,
  renderWeatherSectionHtml,
} from "./farming_weather_ui.js";

const FARM_IMAGE_OPTS = {
  ...CONFIG.IMAGE,
  MAX_EDGE: 1024,
  RETRY_MAX_EDGE: 800,
};

/**
 * Creates the outdoor quick-logging, hybrid weather, AI helper, and timeline module for the 농사 tab.
 */
export function createFarmingModule(ctx) {
  const state = {
    container: null,
    unmounted: false,
    loading: false,
    loaded: false,
    loadingMore: false,
    capabilities: { photoUpload: true },
    regionLabel: ctx.config?.farmRegion || "",
    weather: null,
    weatherExpanded: false,
    crops: [],
    logs: [],
    nextCursor: null,
    selectedCropIds: new Set(),
    selectedActions: new Set(),
    memo: "",
    photo: null,
    diagnosis: null,
    parsing: false,
    diagnosing: false,
    saving: false,
    filter: "all",
    blobUrls: new Map(),
    photoLoading: new Set(),
    photoFailed: new Set(),
    photoObserver: null,
    abortController: null,
  };

  function disconnectPhotoObserver() {
    if (state.photoObserver) {
      state.photoObserver.disconnect();
      state.photoObserver = null;
    }
  }

  function revokeAllBlobUrls() {
    disconnectPhotoObserver();
    const URLApi = globalThis.URL;
    if (URLApi?.revokeObjectURL) {
      for (const blobUrl of state.blobUrls.values()) {
        try {
          URLApi.revokeObjectURL(blobUrl);
        } catch {
          // ignore revoke errors
        }
      }
    }
    state.blobUrls.clear();
    state.photoLoading.clear();
    state.photoFailed.clear();
  }

  function getCropNameMap() {
    return new Map(state.crops.map((c) => [c.id, c.name]));
  }

  function getFilteredLogs() {
    if (state.filter === "harvest") {
      return state.logs.filter((log) => Array.isArray(log.actions) && log.actions.includes("수확"));
    }
    if (state.filter.startsWith("crop:")) {
      const targetId = state.filter.slice(5);
      return state.logs.filter((log) => Array.isArray(log.cropIds) && log.cropIds.includes(targetId));
    }
    return state.logs;
  }

  function applyLoadedPhotoToSlot(slot, photoKey, blobUrl) {
    if (!slot || !slot.isConnected) return;
    slot.innerHTML = `
      <button type="button" class="farm-photo-trigger" data-open-photo="${escapeHtml(photoKey)}">
        <img src="${escapeHtml(blobUrl)}" alt="텃밭 기록 사진" class="farm-photo-img" />
      </button>
    `;
    slot.querySelector("[data-open-photo]")?.addEventListener("click", () => {
      openPhotoViewerModal(ctx, blobUrl, "텃밭 사진");
    });
  }

  async function loadPhotoForSlot(slot, photoKey) {
    if (!photoKey || state.unmounted) return;
    const cachedUrl = state.blobUrls.get(photoKey);
    if (cachedUrl) {
      applyLoadedPhotoToSlot(slot, photoKey, cachedUrl);
      return;
    }
    if (state.photoLoading.has(photoKey) || !ctx.api?.isConfigured?.()) return;

    state.photoLoading.add(photoKey);
    try {
      const blob = await ctx.api.fetchFarmPhotoBlob(photoKey, {
        signal: state.abortController?.signal,
      });
      if (state.unmounted) return;
      const URLApi = globalThis.URL;
      if (!URLApi?.createObjectURL) return;
      const blobUrl = URLApi.createObjectURL(blob);
      state.blobUrls.set(photoKey, blobUrl);
      state.photoFailed.delete(photoKey);
      const matchingSlots = state.container?.querySelectorAll(`[data-photo-key="${CSS.escape(photoKey)}"]`) || [];
      matchingSlots.forEach((el) => applyLoadedPhotoToSlot(el, photoKey, blobUrl));
    } catch (err) {
      if (err?.code === "aborted" || state.unmounted) return;
      state.photoFailed.add(photoKey);
      if (slot && slot.isConnected) {
        slot.innerHTML = `<span class="farm-photo-status">사진을 불러오지 못했어요</span>`;
      }
    } finally {
      state.photoLoading.delete(photoKey);
    }
  }

  function setupPhotoObserver() {
    disconnectPhotoObserver();
    if (!state.container || state.unmounted) return;
    const slots = Array.from(state.container.querySelectorAll(".farm-photo-slot[data-photo-key]"));
    if (slots.length === 0) return;

    const pendingSlots = [];
    for (const slot of slots) {
      const key = slot.getAttribute("data-photo-key");
      if (!key) continue;
      const cached = state.blobUrls.get(key);
      if (cached) {
        applyLoadedPhotoToSlot(slot, key, cached);
      } else {
        pendingSlots.push(slot);
      }
    }

    if (pendingSlots.length === 0) return;

    if (typeof globalThis.IntersectionObserver !== "function") {
      pendingSlots.forEach((slot) => {
        const key = slot.getAttribute("data-photo-key");
        if (key) loadPhotoForSlot(slot, key);
      });
      return;
    }

    state.photoObserver = new globalThis.IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const slot = entry.target;
          state.photoObserver?.unobserve(slot);
          const key = slot.getAttribute("data-photo-key");
          if (key) loadPhotoForSlot(slot, key);
        }
      },
      { rootMargin: "120px 0px" }
    );

    pendingSlots.forEach((slot) => state.photoObserver.observe(slot));
  }

  async function loadBootstrap(cursor = "") {
    if (!ctx.api?.isConfigured?.()) {
      state.loaded = true;
      state.loading = false;
      render();
      return;
    }

    if (cursor) {
      state.loadingMore = true;
    } else {
      state.abortController?.abort();
      state.abortController = new AbortController();
      revokeAllBlobUrls();
      state.loading = true;
    }
    render();

    try {
      const data = await ctx.api.getFarmingBootstrap(cursor);
      if (state.unmounted) return;

      state.capabilities = {
        photoUpload: Boolean(data?.capabilities?.photoUpload),
      };
      state.regionLabel = data?.regionLabel || ctx.config?.farmRegion || "";
      state.weather = data?.weather || null;
      state.crops = Array.isArray(data?.crops) ? data.crops : [];

      const incomingLogs = Array.isArray(data?.logs) ? data.logs : [];
      if (cursor) {
        const existingIds = new Set(state.logs.map((l) => l.id));
        const extra = incomingLogs.filter((l) => !existingIds.has(l.id));
        state.logs = [...state.logs, ...extra];
      } else {
        state.logs = incomingLogs;
      }
      state.nextCursor = data?.nextCursor || null;
      state.loaded = true;
    } catch (err) {
      if (!state.unmounted) {
        ctx.toast(toFriendlyMessage(err), { tone: "danger" });
      }
    } finally {
      state.loading = false;
      state.loadingMore = false;
      if (!state.unmounted) render();
    }
  }

  function formatDiagnosisMemoText(diag) {
    if (!diag) return "";
    const parts = [diag.summary, diag.cause ? `원인: ${diag.cause}` : ""];
    if (Array.isArray(diag.actions) && diag.actions.length > 0) {
      parts.push(`할 일: ${diag.actions.join(" / ")}`);
    }
    return parts.filter(Boolean).join("\n");
  }

  async function handleAutoParse(btn) {
    if (!ctx.api?.isConfigured?.()) {
      ctx.toast("체험 모드에서는 AI 자동 분류를 쓸 수 없어요.", { tone: "warn" });
      return;
    }
    if (!state.memo.trim()) {
      ctx.toast("먼저 메모 칸에 말씀이나 내용을 적어 주세요.", { tone: "warn" });
      return;
    }

    await ctx.lock.run("farm-ai-parse", () =>
      withButtonLock(btn, async () => {
        state.parsing = true;
        try {
          const res = await ctx.api.parseFarmMemo({
            text: state.memo.trim(),
            crops: state.crops.map((c) => ({ id: c.id, name: c.name })),
          });
          if (state.unmounted) return;
          if (Array.isArray(res?.cropIds)) {
            state.selectedCropIds = new Set(res.cropIds);
          }
          if (Array.isArray(res?.actions) && res.actions.length > 0) {
            state.selectedActions = new Set(res.actions);
          }
          if (typeof res?.cleanedMemo === "string" && res.cleanedMemo.trim()) {
            state.memo = res.cleanedMemo.trim();
          }
          ctx.toast("알맞은 작물과 작업으로 정리했어요 ✨");
          render();
        } catch (err) {
          ctx.toast(toFriendlyMessage(err), { tone: "danger" });
        } finally {
          state.parsing = false;
        }
      }, { busyText: "분류 중…" })
    );
  }

  async function handleDiagnosePhoto(btn) {
    if (!ctx.api?.isConfigured?.()) {
      ctx.toast("체험 모드에서는 AI 진단을 쓸 수 없어요.", { tone: "warn" });
      return;
    }
    if (!state.photo?.base64) {
      ctx.toast("먼저 사진을 올려 주세요.", { tone: "warn" });
      return;
    }

    const selectedCropNames = Array.from(state.selectedCropIds)
      .map((id) => state.crops.find((c) => c.id === id)?.name)
      .filter(Boolean);

    await ctx.lock.run("farm-ai-diagnose", () =>
      withButtonLock(btn, async () => {
        state.diagnosing = true;
        try {
          const res = await ctx.api.diagnoseFarmPhoto({
            imageBase64: state.photo.base64,
            mimeType: state.photo.mimeType,
            cropName: selectedCropNames[0] || "",
          });
          if (state.unmounted) return;
          state.diagnosis = res;
          ctx.toast("사진 진단을 마쳤어요 🔍");
          render();
        } catch (err) {
          ctx.toast(toFriendlyMessage(err), { tone: "danger" });
        } finally {
          state.diagnosing = false;
        }
      }, { busyText: "살피는 중…" })
    );
  }

  async function handleSaveLog(btn) {
    if (!ctx.api?.isConfigured?.()) {
      ctx.toast("체험 모드에서는 저장되지 않아요. 연결 링크로 열어 주세요.", { tone: "warn" });
      return;
    }

    const actions = Array.from(state.selectedActions);
    const memoText = state.memo.trim();
    const diagText = formatDiagnosisMemoText(state.diagnosis);
    if (actions.length === 0 && !memoText && !state.photo && !diagText) {
      ctx.toast("작업 버튼을 누르거나 메모·사진을 넣어 주세요.", { tone: "warn" });
      return;
    }

    await ctx.lock.run("farm-log-save", () =>
      withButtonLock(btn, async () => {
        state.saving = true;
        try {
          let photoKey = "";
          if (state.photo?.base64 && state.capabilities.photoUpload) {
            const up = await ctx.api.uploadFarmPhoto({
              imageBase64: state.photo.base64,
              mimeType: state.photo.mimeType,
            });
            photoKey = up?.photoKey || "";
          }

          const cropIds = Array.from(state.selectedCropIds);
          const cropMap = getCropNameMap();
          const cropNames = cropIds.map((id) => cropMap.get(id)).filter(Boolean);

          const res = await ctx.api.createFarmLog({
            date: getKstDateString(),
            cropIds,
            cropNames,
            actions: actions.length > 0 ? actions : ["메모"],
            memo: memoText,
            photoKey,
            aiDiagnosis: diagText,
          });
          if (state.unmounted) return;

          if (res?.log) {
            state.logs = [res.log, ...state.logs];
          }
          state.selectedCropIds.clear();
          state.selectedActions.clear();
          state.memo = "";
          state.photo = null;
          state.diagnosis = null;

          if (!state.capabilities.photoUpload && !photoKey) {
            ctx.toast("기록을 저장했어요 🌱");
          } else {
            ctx.toast("텃밭 일지에 저장했어요 🌱");
          }
          render();
        } catch (err) {
          ctx.toast(toFriendlyMessage(err), { tone: "danger" });
        } finally {
          state.saving = false;
        }
      }, { busyText: "저장 중…" })
    );
  }

  function render() {
    if (!state.container || state.unmounted) return;
    const isDemo = !ctx.api?.isConfigured?.();
    const activeCrops = state.crops.filter((c) => c.status === "재배중");
    const selectableCrops = activeCrops.length > 0 ? activeCrops : state.crops;
    const singleSelectedCrop =
      state.selectedCropIds.size === 1
        ? state.crops.find((c) => c.id === Array.from(state.selectedCropIds)[0])
        : null;
    const cropMap = getCropNameMap();
    const filteredLogs = getFilteredLogs();

    state.container.innerHTML = `
      ${renderWeatherSectionHtml(state.weather, state.regionLabel, state.weatherExpanded)}

      <section class="card" id="farmComposerCard">
        <div class="farm-card-head">
          <h2 class="farm-heading">🌱 오늘 텃밭 기록</h2>
          <button type="button" id="openCropManagerBtn" class="btn btn-soft">⚙️ 작물 관리</button>
        </div>

        ${isDemo ? `
          <div class="banner is-warn" role="status">
            <p class="banner-text">체험 모드에서는 텃밭 기록을 불러오거나 저장할 수 없어요. 가족 연결 링크로 열면 바로 쓰실 수 있어요.</p>
          </div>
        ` : ""}

        <div class="field">
          <span class="field-label">어떤 작물인가요? (안 고르면 '텃밭 전체')</span>
          <div class="farm-chip-grid" id="farmCropChips">
            ${selectableCrops.map((crop) => {
              const selected = state.selectedCropIds.has(crop.id);
              return `
                <button
                  type="button"
                  class="farm-chip${selected ? " is-selected" : ""}"
                  data-farm-crop-id="${escapeHtml(crop.id)}"
                  aria-pressed="${selected ? "true" : "false"}"
                >${escapeHtml(crop.name)}</button>
              `;
            }).join("")}
            ${selectableCrops.length === 0 ? `<span class="section-label">'작물 관리'에서 기르는 작물을 먼저 추가해 보세요.</span>` : ""}
          </div>
          ${singleSelectedCrop ? `
            <button type="button" id="openSelectedCropGuideBtn" class="btn btn-soft btn-block">
              🌱 ${escapeHtml(singleSelectedCrop.name)} 이번 달 관리법 보기
            </button>
          ` : ""}
        </div>

        <div class="field">
          <span class="field-label">무슨 일을 하셨나요? (여러 개 선택 가능)</span>
          <div class="farm-action-grid" id="farmActionButtons">
            ${FARM_ACTIONS.map((act) => {
              const selected = state.selectedActions.has(act.key);
              return `
                <button
                  type="button"
                  class="farm-action-btn${selected ? " is-selected" : ""}"
                  data-farm-action="${escapeHtml(act.key)}"
                  aria-pressed="${selected ? "true" : "false"}"
                >${act.icon} ${escapeHtml(act.label)}</button>
              `;
            }).join("")}
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="farmMemoInput">남길 말씀 · 메모</label>
          <p class="farm-dictation-hint">🎤 스마트폰 키보드 마이크(받아쓰기)로 말하고 '자동 분류'를 누르면 작물과 작업이 바로 골라져요.</p>
          <textarea
            id="farmMemoInput"
            class="textarea"
            rows="3"
            maxlength="1500"
            placeholder="예: 오늘 오전에 방울토마토 물 주고 순 좀 쳐 줬어."
          >${escapeHtml(state.memo)}</textarea>
        </div>

        <div class="btn-row">
          <button type="button" id="farmAiParseBtn" class="btn btn-soft">✨ 자동 분류</button>
          <button type="button" id="farmPhotoPickBtn" class="btn btn-soft">📷 사진 추가</button>
        </div>
        <input id="farmPhotoInput" type="file" accept="image/*" hidden />

        ${!state.capabilities.photoUpload && !isDemo ? `
          <p class="farm-dictation-hint">※ 사진 보관함(R2) 연결 전이라 사진은 AI 병해충 진단에 쓰이고, 일지에는 글·진단 내용이 저장돼요.</p>
        ` : ""}

        ${state.photo ? `
          <div class="thumb-wrap" id="farmPhotoPreviewBox">
            <img src="${escapeHtml(state.photo.previewUrl)}" alt="고른 텃밭 사진" class="thumb" />
            <div class="btn-row">
              <button type="button" id="farmDiagnoseBtn" class="btn btn-soft">🔍 AI 진단</button>
              <button type="button" id="farmClearPhotoBtn" class="btn btn-ghost">사진 빼기</button>
            </div>
          </div>
        ` : ""}

        ${state.diagnosis ? `
          <div class="farm-diagnose-box" id="farmDiagnosisBox">
            <p class="farm-diagnose-title">🔍 AI 잎·작물 살핌 결과</p>
            <p class="farm-diagnose-text">${escapeHtml(state.diagnosis.summary)}</p>
            ${state.diagnosis.cause ? `<p class="farm-diagnose-text"><strong>원인 추측:</strong> ${escapeHtml(state.diagnosis.cause)}</p>` : ""}
            ${Array.isArray(state.diagnosis.actions) && state.diagnosis.actions.length > 0 ? `
              <ul class="farm-diagnose-actions">
                ${state.diagnosis.actions.map((a) => `<li>${escapeHtml(a)}</li>`).join("")}
              </ul>
            ` : ""}
            <button type="button" id="applyDiagnosisMemoBtn" class="btn btn-soft btn-block">📝 일지 메모에 넣기</button>
          </div>
        ` : ""}

        <button type="button" id="saveFarmLogBtn" class="btn btn-primary btn-block">💾 기록 저장</button>
      </section>

      <section class="card" id="farmTimelineSection">
        <div class="farm-card-head">
          <h2 class="farm-heading">📖 텃밭 일지</h2>
          ${!isDemo ? `
            <button type="button" id="farmRefreshBtn" class="btn btn-soft" ${state.loading ? "disabled" : ""}>
              ${state.loading ? "불러오는 중…" : "🔄 새로고침"}
            </button>
          ` : ""}
        </div>

        <div class="farm-filter-row" id="farmFilterRow">
          <button type="button" class="farm-filter-chip${state.filter === "all" ? " is-active" : ""}" data-farm-filter="all">전체</button>
          <button type="button" class="farm-filter-chip${state.filter === "harvest" ? " is-active" : ""}" data-farm-filter="harvest">🧺 수확</button>
          ${state.crops.map((crop) => {
            const key = `crop:${crop.id}`;
            return `
              <button
                type="button"
                class="farm-filter-chip${state.filter === key ? " is-active" : ""}"
                data-farm-filter="${escapeHtml(key)}"
              >${escapeHtml(crop.name)}</button>
            `;
          }).join("")}
        </div>

        ${state.loading && state.logs.length === 0 ? `
          <div class="center-state">
            <div class="spinner" aria-hidden="true"></div>
            <p class="overlay-desc">텃밭 일지를 불러오고 있어요…</p>
          </div>
        ` : filteredLogs.length > 0 ? `
          <div class="list-stack" id="farmLogsList">
            ${filteredLogs.map((log) => {
              const cropNames = (log.cropIds || []).map((id) => cropMap.get(id)).filter(Boolean);
              const badgeCrops = cropNames.length > 0 ? cropNames.join(", ") : "텃밭 전체";
              const actions = Array.isArray(log.actions) ? log.actions : [];
              return `
                <article class="farm-log-card" data-log-id="${escapeHtml(log.id)}">
                  <div class="farm-log-head">
                    <div>
                      <h3 class="farm-log-title">${escapeHtml(log.title || "텃밭 기록")}</h3>
                      <p class="farm-log-date">${escapeHtml(formatFarmDateLabel(log.date))} · ${escapeHtml(badgeCrops)}</p>
                    </div>
                    <button type="button" class="farm-log-del-btn" data-delete-log="${escapeHtml(log.id)}">삭제</button>
                  </div>

                  ${actions.length > 0 ? `
                    <div class="stock-badges-row">
                      ${actions.map((a) => `<span class="badge is-progress">${escapeHtml(a)}</span>`).join("")}
                    </div>
                  ` : ""}

                  ${log.memo ? `<p class="farm-log-memo">${escapeHtml(log.memo)}</p>` : ""}

                  ${log.photoKey ? `
                    <div class="farm-photo-slot" data-photo-key="${escapeHtml(log.photoKey)}">
                      <span class="farm-photo-status">사진 불러오는 중…</span>
                    </div>
                  ` : ""}

                  ${log.aiDiagnosis ? `
                    <div class="terms-box">
                      <p class="section-label">🔍 AI 살핌 메모</p>
                      <p class="farm-diagnose-text">${escapeHtml(log.aiDiagnosis)}</p>
                    </div>
                  ` : ""}

                  ${log.familyNote ? `
                    <div class="farm-family-note" role="note">
                      💬 가족 한마디: ${escapeHtml(log.familyNote)}
                    </div>
                  ` : ""}
                </article>
              `;
            }).join("")}
          </div>

          ${state.nextCursor ? `
            <button type="button" id="loadMoreFarmLogsBtn" class="btn btn-soft btn-block" ${state.loadingMore ? "disabled" : ""}>
              ${state.loadingMore ? "불러오는 중…" : "이전 기록 더 보기"}
            </button>
          ` : ""}
        ` : `
          <div class="center-state">
            <p class="overlay-desc">${state.filter === "all" ? "아직 남겨진 기록이 없어요. 위에서 첫 텃밭 기록을 남겨 보세요." : "선택한 조건에 맞는 기록이 아직 없어요."}</p>
          </div>
        `}
      </section>
    `;

    bindEvents();
    setupPhotoObserver();
  }

  function bindEvents() {
    const root = state.container;
    if (!root) return;

    root.querySelector("#farmWeatherToggleBtn")?.addEventListener("click", () => {
      state.weatherExpanded = !state.weatherExpanded;
      render();
    });

    root.querySelector("#openCropManagerBtn")?.addEventListener("click", () => {
      if (!ctx.api?.isConfigured?.()) {
        ctx.toast("체험 모드에서는 작물 관리를 저장할 수 없어요.", { tone: "warn" });
        return;
      }
      openCropManagerModal(ctx, {
        crops: state.crops,
        regionLabel: state.regionLabel,
        onChanged: (nextCrops) => {
          state.crops = nextCrops;
          render();
        },
      });
    });

    root.querySelector("#openSelectedCropGuideBtn")?.addEventListener("click", () => {
      const id = Array.from(state.selectedCropIds)[0];
      const crop = state.crops.find((c) => c.id === id);
      if (crop) openCropGuideModal(ctx, { crop, regionLabel: state.regionLabel });
    });

    root.querySelectorAll("[data-farm-crop-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-farm-crop-id");
        if (!id) return;
        if (state.selectedCropIds.has(id)) state.selectedCropIds.delete(id);
        else state.selectedCropIds.add(id);
        render();
      });
    });

    root.querySelectorAll("[data-farm-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.getAttribute("data-farm-action");
        if (!act) return;
        if (state.selectedActions.has(act)) state.selectedActions.delete(act);
        else state.selectedActions.add(act);
        render();
      });
    });

    root.querySelector("#farmMemoInput")?.addEventListener("input", (e) => {
      state.memo = e.target.value;
    });

    const parseBtn = root.querySelector("#farmAiParseBtn");
    parseBtn?.addEventListener("click", () => handleAutoParse(parseBtn));

    const photoInput = root.querySelector("#farmPhotoInput");
    root.querySelector("#farmPhotoPickBtn")?.addEventListener("click", () => {
      photoInput?.click();
    });

    photoInput?.addEventListener("change", async (e) => {
      const file = e.target?.files?.[0];
      if (!file) return;
      try {
        const compressed = await compressImageFile(file, FARM_IMAGE_OPTS);
        if (state.unmounted) return;
        state.photo = compressed;
        state.diagnosis = null;
        render();
      } catch (err) {
        ctx.toast(err?.userMessage || "사진을 읽지 못했어요. 다른 사진을 골라 주세요.", { tone: "danger" });
      }
    });

    const diagnoseBtn = root.querySelector("#farmDiagnoseBtn");
    diagnoseBtn?.addEventListener("click", () => handleDiagnosePhoto(diagnoseBtn));

    root.querySelector("#farmClearPhotoBtn")?.addEventListener("click", () => {
      state.photo = null;
      state.diagnosis = null;
      render();
    });

    root.querySelector("#applyDiagnosisMemoBtn")?.addEventListener("click", () => {
      const diagText = formatDiagnosisMemoText(state.diagnosis);
      if (!diagText) return;
      state.memo = state.memo.trim() ? `${state.memo.trim()}\n\n${diagText}` : diagText;
      ctx.toast("진단 내용을 메모에 넣었어요");
      render();
    });

    const saveBtn = root.querySelector("#saveFarmLogBtn");
    saveBtn?.addEventListener("click", () => handleSaveLog(saveBtn));

    root.querySelector("#farmRefreshBtn")?.addEventListener("click", () => {
      loadBootstrap("");
    });

    root.querySelector("#loadMoreFarmLogsBtn")?.addEventListener("click", () => {
      if (state.nextCursor) loadBootstrap(state.nextCursor);
    });

    root.querySelectorAll("[data-farm-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.filter = btn.getAttribute("data-farm-filter") || "all";
        render();
      });
    });

    root.querySelectorAll("[data-delete-log]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-delete-log");
        const log = state.logs.find((l) => l.id === id);
        if (!log) return;
        openConfirmDeleteLogModal(ctx, log.title, async () => {
          try {
            await ctx.api.deleteFarmLog(id);
            state.logs = state.logs.filter((l) => l.id !== id);
            ctx.toast("기록을 지웠어요");
            render();
            return true;
          } catch (err) {
            ctx.toast(toFriendlyMessage(err), { tone: "danger" });
            return false;
          }
        });
      });
    });
  }

  return {
    mount(container) {
      state.container = container;
      state.unmounted = false;
      if (!state.loaded) {
        loadBootstrap("");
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
      revokeAllBlobUrls();
      if (state.container) {
        state.container.innerHTML = "";
      }
      state.container = null;
    },
  };
}
