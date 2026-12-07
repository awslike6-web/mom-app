import { escapeHtml } from "../ui.js";

/**
 * Creates a generic placeholder tab module for upcoming features (주식, 농사).
 */
export function createPlaceholderModule(ctx, tabDef) {
  let rootEl = null;

  function render() {
    if (!rootEl) return;
    let extraLine = "";
    if (tabDef?.route === "farming" && ctx.config?.farmRegion) {
      extraLine = `설정된 지역: ${ctx.config.farmRegion}`;
    } else if (tabDef?.route === "stocks" && ctx.config?.stockWatchlist) {
      extraLine = `관심 종목: ${ctx.config.stockWatchlist}`;
    }

    rootEl.innerHTML = `
      <section class="card center-state">
        <h2 class="term">${tabDef?.icon || "🌱"} ${escapeHtml(tabDef?.label || "메뉴")}</h2>
        <p class="overlay-desc">준비 중이에요 🌱<br />곧 이 메뉴에서 만나요.</p>
        ${extraLine ? `<div class="guide-box">${escapeHtml(extraLine)}</div>` : ""}
      </section>
    `;
  }

  return {
    mount(container) {
      rootEl = container;
      render();
    },
    update() {
      render();
    },
    unmount() {
      if (rootEl) rootEl.innerHTML = "";
      rootEl = null;
    },
  };
}
