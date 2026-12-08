import { toFriendlyMessage } from "../api.js";
import { CONFIG } from "../config.js";
import { getKstDateString } from "../srs.js";
import { escapeHtml, withButtonLock } from "../ui.js";

export const FARM_ACTIONS = [
  { key: "물주기", icon: "💧", label: "물주기" },
  { key: "거름·약", icon: "🌿", label: "거름·약" },
  { key: "수확", icon: "🧺", label: "수확" },
  { key: "손질", icon: "✂️", label: "손질" },
  { key: "메모", icon: "📝", label: "메모" },
];

export const CROP_STATUSES = ["재배중", "휴식", "완료"];

const WEEKDAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];

/**
 * Formats YYYY-MM-DD as "M/D (요일)" safely in UTC without local timezone drift.
 */
export function formatFarmDateLabel(ymd) {
  if (typeof ymd !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return String(ymd || "");
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = WEEKDAYS_KO[dt.getUTCDay()] || "";
  return `${m}/${d} (${dow})`;
}

/**
 * Renders the top single-line weather banner, <= 3C frost warning, and 7-day forecast accordion.
 */
export function renderWeatherSectionHtml(weather, regionLabel, expanded = false) {
  if (!weather) {
    return `
      <section class="farm-weather-card" id="farmWeatherCard">
        <p class="farm-weather-summary">
          ${regionLabel
            ? `🌤️ ${escapeHtml(regionLabel)} 날씨를 준비 중이에요.`
            : "🌤️ 노션 '운영 설정'에 [농사] 위도·경도를 넣으면 텃밭 날씨와 서리 주의보를 보여 드려요."}
        </p>
      </section>
    `;
  }

  const days = Array.isArray(weather.days) ? weather.days : [];
  const frost = weather.frostWarning;
  const sourceNote = weather.provider === "hybrid-kma"
    ? "오늘~모레: 기상청 단기예보 · 그 이후: Open-Meteo"
    : "Open-Meteo 7일 예보 (기상청 예보 대기/폴백)";

  return `
    <section class="farm-weather-card" id="farmWeatherCard">
      <button
        type="button"
        id="farmWeatherToggleBtn"
        class="farm-weather-toggle"
        aria-expanded="${expanded ? "true" : "false"}"
      >
        <span class="farm-weather-summary">${escapeHtml(weather.summaryLine || "오늘 날씨")}</span>
        <span class="farm-weather-chevron">${expanded ? "접기 ▲" : "7일 예보 ▼"}</span>
      </button>

      ${frost?.active ? `
        <div class="farm-frost-banner" id="farmFrostBanner" role="status">
          ❄️ ${escapeHtml(frost.message)}
        </div>
      ` : ""}

      ${expanded && days.length > 0 ? `
        <div class="farm-forecast-list" id="farmForecastList">
          ${days.map((day, idx) => {
            const isFrost = typeof day.tempMin === "number" && day.tempMin <= 3;
            const dateText = idx === 0 ? "오늘" : idx === 1 ? "내일" : formatFarmDateLabel(day.date);
            const popText = day.pop >= 20 ? ` · 💧${day.pop}%` : "";
            const tempText =
              day.tempMin !== null && day.tempMax !== null
                ? `${day.tempMin}° / ${day.tempMax}°`
                : day.tempMax !== null
                  ? `${day.tempMax}°`
                  : "-";
            return `
              <div class="farm-forecast-row${isFrost ? " is-frost" : ""}">
                <span class="farm-forecast-date">${escapeHtml(dateText)}</span>
                <span class="farm-forecast-cond">${escapeHtml(day.icon || "🌤️")} ${escapeHtml(day.condition || "")}${escapeHtml(popText)}</span>
                <span class="farm-forecast-temps">${escapeHtml(tempText)}</span>
              </div>
            `;
          }).join("")}
          <p class="farm-forecast-note">${escapeHtml(sourceNote)}</p>
        </div>
      ` : ""}
    </section>
  `;
}

/**
 * Opens the monthly crop care guide modal, cached per crop & month in localStorage.
 */
export function openCropGuideModal(ctx, { crop, regionLabel = "" }) {
  const root = ctx.overlayRoot;
  if (!root || !crop) return;

  const todayKst = getKstDateString();
  const yyyyMm = todayKst.slice(0, 7);
  const month = Number.parseInt(todayKst.slice(5, 7), 10) || 1;
  const cacheKey = `${CONFIG.STORAGE_KEYS.FARM_GUIDE_PREFIX}${crop.id}:${yyyyMm}`;

  let loading = false;
  let errorMsg = "";
  let cached = ctx.store?.getJson?.(cacheKey, null);
  let lines = Array.isArray(cached?.lines) ? cached.lines : [];

  function renderModal() {
    root.innerHTML = `
      <div id="farmGuideOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="farmGuideTitle">
        <div class="overlay-card">
          <div class="modal-header-row">
            <h2 id="farmGuideTitle" class="overlay-title">🌱 ${escapeHtml(crop.name)} ${month}월 관리법</h2>
            <button type="button" id="closeFarmGuideBtn" class="modal-close-btn">닫기</button>
          </div>
          ${regionLabel ? `<p class="section-label">지역 기준: ${escapeHtml(regionLabel)}</p>` : ""}

          ${loading ? `
            <div class="center-state">
              <div class="spinner" aria-hidden="true"></div>
              <p class="overlay-desc">${month}월 관리 요령을 정리하고 있어요…</p>
            </div>
          ` : errorMsg ? `
            <div class="banner is-warn" role="status">
              <p class="banner-text">${escapeHtml(errorMsg)}</p>
            </div>
          ` : lines.length > 0 ? `
            <ul class="farm-guide-lines">
              ${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}
            </ul>
          ` : `
            <p class="overlay-desc">아직 불러온 관리법이 없어요.</p>
          `}

          <button type="button" id="refreshFarmGuideBtn" class="btn btn-soft btn-block" ${loading ? "disabled" : ""}>
            🔄 관리법 새로 받아보기
          </button>
        </div>
      </div>
    `;

    root.querySelector("#closeFarmGuideBtn")?.addEventListener("click", () => {
      root.innerHTML = "";
    });
    root.querySelector("#refreshFarmGuideBtn")?.addEventListener("click", () => {
      fetchGuide(true);
    });
  }

  async function fetchGuide(force = false) {
    if (!force && lines.length > 0) {
      renderModal();
      return;
    }
    if (!ctx.api?.isConfigured?.()) {
      lines = [
        `${month}월에는 흙 마름을 보며 아침 시간에 물을 맞춰 주세요.`,
        "시든 잎이나 겹친 줄기를 정리해 햇빛과 바람이 잘 통하게 해 주세요.",
        "저온 예보가 있는 날은 저녁 전에 얇은 덮개로 보온해 주세요.",
      ];
      renderModal();
      return;
    }

    loading = true;
    errorMsg = "";
    renderModal();
    try {
      const res = await ctx.api.getFarmCropGuide({
        cropName: crop.name,
        regionLabel,
        month,
      });
      lines = Array.isArray(res?.lines) ? res.lines : [];
      if (lines.length > 0) {
        ctx.store?.setJson?.(cacheKey, { lines, savedAt: todayKst });
      }
    } catch (err) {
      errorMsg = toFriendlyMessage(err);
    } finally {
      loading = false;
      renderModal();
    }
  }

  fetchGuide(false);
}

/**
 * Opens the crop management modal for adding crops and changing status/zone/memo.
 */
export function openCropManagerModal(ctx, { crops = [], regionLabel = "", onChanged } = {}) {
  const root = ctx.overlayRoot;
  if (!root) return;

  let localCrops = crops.slice();
  let newName = "";
  let newZone = "";
  let newDate = "";
  let newMemo = "";

  function renderModal() {
    root.innerHTML = `
      <div id="farmCropOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="farmCropTitle">
        <div class="overlay-card">
          <div class="modal-header-row">
            <h2 id="farmCropTitle" class="overlay-title">🌾 내 텃밭 작물 관리</h2>
            <button type="button" id="closeCropModalBtn" class="modal-close-btn">닫기</button>
          </div>

          <div class="card">
            <h3 class="farm-heading">새 작물 등록</h3>
            <div class="field">
              <label class="field-label" for="newCropNameInput">작물 이름</label>
              <input id="newCropNameInput" type="text" class="input" maxlength="60" value="${escapeHtml(newName)}" placeholder="예: 방울토마토, 상추, 고추" />
            </div>
            <div class="field">
              <label class="field-label" for="newCropZoneInput">구역 (선택)</label>
              <input id="newCropZoneInput" type="text" class="input" maxlength="60" value="${escapeHtml(newZone)}" placeholder="예: 아랫밭 1줄, 화분" />
            </div>
            <div class="field">
              <label class="field-label" for="newCropDateInput">심은 날 (선택)</label>
              <input id="newCropDateInput" type="date" class="input" value="${escapeHtml(newDate)}" />
            </div>
            <div class="field">
              <label class="field-label" for="newCropMemoInput">작물 메모 (선택)</label>
              <input id="newCropMemoInput" type="text" class="input" maxlength="200" value="${escapeHtml(newMemo)}" placeholder="예: 모종 10포기 심음" />
            </div>
            <button type="button" id="addCropSubmitBtn" class="btn btn-primary btn-block">➕ 작물 추가하기</button>
          </div>

          ${localCrops.length > 0 ? `
            <div class="list-stack">
              ${localCrops.map((crop) => `
                <div class="farm-crop-item" data-crop-row="${escapeHtml(crop.id)}">
                  <div class="farm-crop-item-head">
                    <p class="farm-crop-name">${escapeHtml(crop.name)}</p>
                    <button type="button" class="btn btn-soft" data-crop-guide="${escapeHtml(crop.id)}">🌱 관리법</button>
                  </div>
                  ${crop.zone || crop.plantedDate ? `
                    <p class="section-label">
                      ${crop.zone ? `구역: ${escapeHtml(crop.zone)}` : ""}
                      ${crop.zone && crop.plantedDate ? " · " : ""}
                      ${crop.plantedDate ? `심은 날: ${escapeHtml(crop.plantedDate)}` : ""}
                    </p>
                  ` : ""}
                  <div class="farm-status-row">
                    ${CROP_STATUSES.map((st) => `
                      <button
                        type="button"
                        class="farm-status-btn${crop.status === st ? " is-active" : ""}"
                        data-crop-status="${escapeHtml(crop.id)}"
                        data-status-val="${escapeHtml(st)}"
                      >${escapeHtml(st)}</button>
                    `).join("")}
                  </div>
                </div>
              `).join("")}
            </div>
          ` : `
            <p class="overlay-desc">아직 등록된 작물이 없어요. 위에서 첫 작물을 추가해 보세요.</p>
          `}
        </div>
      </div>
    `;

    root.querySelector("#closeCropModalBtn")?.addEventListener("click", () => {
      root.innerHTML = "";
    });

    root.querySelector("#newCropNameInput")?.addEventListener("input", (e) => { newName = e.target.value; });
    root.querySelector("#newCropZoneInput")?.addEventListener("input", (e) => { newZone = e.target.value; });
    root.querySelector("#newCropDateInput")?.addEventListener("input", (e) => { newDate = e.target.value; });
    root.querySelector("#newCropMemoInput")?.addEventListener("input", (e) => { newMemo = e.target.value; });

    const addBtn = root.querySelector("#addCropSubmitBtn");
    addBtn?.addEventListener("click", async () => {
      if (!newName.trim()) {
        ctx.toast("작물 이름을 먼저 적어 주세요.", { tone: "warn" });
        return;
      }
      await ctx.lock.run("farm-crop-add", () =>
        withButtonLock(addBtn, async () => {
          try {
            const res = await ctx.api.createFarmCrop({
              name: newName.trim(),
              status: "재배중",
              zone: newZone.trim(),
              plantedDate: newDate.trim(),
              memo: newMemo.trim(),
            });
            if (res?.crop) {
              localCrops = [res.crop, ...localCrops];
              newName = "";
              newZone = "";
              newDate = "";
              newMemo = "";
              onChanged?.(localCrops);
              ctx.toast("새 작물을 추가했어요 🌱");
              renderModal();
            }
          } catch (err) {
            ctx.toast(toFriendlyMessage(err), { tone: "danger" });
          }
        }, { busyText: "추가 중…" })
      );
    });

    root.querySelectorAll("[data-crop-guide]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-crop-guide");
        const crop = localCrops.find((c) => c.id === id);
        if (crop) openCropGuideModal(ctx, { crop, regionLabel });
      });
    });

    root.querySelectorAll("[data-crop-status]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-crop-status");
        const nextStatus = btn.getAttribute("data-status-val");
        const crop = localCrops.find((c) => c.id === id);
        if (!crop || !nextStatus || crop.status === nextStatus) return;

        await ctx.lock.run(`farm-crop-status:${id}`, async () => {
          try {
            const res = await ctx.api.updateFarmCrop(id, { status: nextStatus });
            localCrops = localCrops.map((c) => (c.id === id ? (res?.crop || { ...c, status: nextStatus }) : c));
            onChanged?.(localCrops);
            ctx.toast(`'${nextStatus}' 상태로 바꿨어요`);
            renderModal();
          } catch (err) {
            ctx.toast(toFriendlyMessage(err), { tone: "danger" });
          }
        });
      });
    });
  }

  renderModal();
}

/**
 * Opens a 1-step confirmation dialog before archiving a farm log entry.
 */
export function openConfirmDeleteLogModal(ctx, title, onConfirm) {
  const root = ctx.overlayRoot;
  if (!root) return;

  root.innerHTML = `
    <div id="farmDeleteLogOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="farmDeleteLogTitle">
      <div class="overlay-card">
        <h2 id="farmDeleteLogTitle" class="overlay-title">이 기록을 지울까요?</h2>
        <p class="overlay-desc"><strong>${escapeHtml(title || "선택한 텃밭 기록")}</strong>을(를) 일지에서 정리합니다.</p>
        <div class="btn-stack">
          <button type="button" id="confirmDeleteFarmLogBtn" class="btn btn-danger btn-block">기록 지우기</button>
          <button type="button" id="cancelDeleteFarmLogBtn" class="btn btn-ghost btn-block">취소</button>
        </div>
      </div>
    </div>
  `;

  const close = () => { root.innerHTML = ""; };
  root.querySelector("#cancelDeleteFarmLogBtn")?.addEventListener("click", close);

  const confirmBtn = root.querySelector("#confirmDeleteFarmLogBtn");
  confirmBtn?.addEventListener("click", async () => {
    await withButtonLock(confirmBtn, async () => {
      const ok = await onConfirm?.();
      if (ok) close();
    }, { busyText: "지우는 중…" });
  });
}

/**
 * Opens a simple modal displaying a larger preview of a farm photo.
 */
export function openPhotoViewerModal(ctx, imageUrl, caption = "") {
  const root = ctx.overlayRoot;
  if (!root || !imageUrl) return;

  root.innerHTML = `
    <div id="farmPhotoViewerOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="farmPhotoViewerTitle">
      <div class="overlay-card">
        <div class="modal-header-row">
          <h2 id="farmPhotoViewerTitle" class="overlay-title">${escapeHtml(caption || "텃밭 사진")}</h2>
          <button type="button" id="closePhotoViewerBtn" class="modal-close-btn">닫기</button>
        </div>
        <img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(caption || "텃밭 사진")}" class="farm-viewer-img" />
      </div>
    </div>
  `;

  root.querySelector("#closePhotoViewerBtn")?.addEventListener("click", () => {
    root.innerHTML = "";
  });
}
