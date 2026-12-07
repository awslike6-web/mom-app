import { ApiError } from "./api.js";
import { CONFIG } from "./config.js";
import { applyLocalKnow, formatMasteryLabel, getKstDateString } from "./srs.js";

function clampNum(val, min, max, fallback) {
  if (typeof val !== "number" || Number.isNaN(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

/**
 * Normalizes remote or cached config into safe bounds and valid tab keys.
 */
export function normalizeConfig(raw = {}) {
  const base = CONFIG.DEFAULT_REMOTE_CONFIG;
  const knownTabKeys = new Set(CONFIG.TABS.map((t) => t.key));
  const rawTabs = Array.isArray(raw?.activeTabs) ? raw.activeTabs : base.activeTabs;
  const activeTabs = rawTabs.filter((k) => knownTabKeys.has(k));

  const appTitle = typeof raw?.appTitle === "string" && raw.appTitle.trim()
    ? raw.appTitle.trim()
    : base.appTitle;

  return {
    appTitle,
    activeTabs: activeTabs.length > 0 ? activeTabs : ["영어"],
    fontScale: clampNum(raw?.fontScale, 0.8, 2.0, base.fontScale),
    ttsRate: clampNum(raw?.ttsRate, 0.5, 1.5, base.ttsRate),
    dailyLimit: Math.round(clampNum(raw?.dailyLimit, 1, 20, base.dailyLimit)),
    farmRegion: typeof raw?.farmRegion === "string" ? raw.farmRegion.trim() : "",
    stockWatchlist: typeof raw?.stockWatchlist === "string" ? raw.stockWatchlist.trim() : "",
  };
}

function normalizeUnit(unit, fallback = "직접 추가") {
  const clean = typeof unit === "string" ? unit.trim() : "";
  if (CONFIG.ALLOWED_UNITS.includes(clean)) return clean;
  return fallback;
}

function isLocalOnlyId(id) {
  const s = String(id || "");
  return s.startsWith("seed-") || s.startsWith("local-");
}

function overlayLocalReviews(items, reviewMap) {
  if (!reviewMap || typeof reviewMap !== "object") return items;
  return items.map((it) => {
    const rec = reviewMap[it.id];
    if (!rec || typeof rec !== "object") return it;
    const reviewCount = typeof rec.reviewCount === "number" && !Number.isNaN(rec.reviewCount)
      ? Math.max(0, Math.floor(rec.reviewCount))
      : (it.reviewCount || 0);
    const lastReviewedAt = typeof rec.lastReviewedAt === "string"
      ? rec.lastReviewedAt
      : (it.lastReviewedAt || "");
    return {
      ...it,
      reviewCount,
      lastReviewedAt,
      mastery: formatMasteryLabel(reviewCount),
    };
  });
}

/**
 * Creates the app data service mediating between Worker API, cache, and demo fallback.
 */
export function createDataService({ api, store, loadSeed, now = () => new Date() }) {
  const KEYS = CONFIG.STORAGE_KEYS;

  function getMode() {
    return api?.isConfigured?.() ? "remote" : "demo";
  }

  async function loadDemoItems() {
    let seedItems = [];
    try {
      const loaded = await loadSeed?.();
      if (Array.isArray(loaded)) seedItems = loaded;
    } catch {
      seedItems = [];
    }
    const localItems = store.getJson(KEYS.LOCAL_ITEMS, []);
    const merged = [
      ...(Array.isArray(localItems) ? localItems : []),
      ...seedItems,
    ];
    const reviewMap = store.getJson(KEYS.LOCAL_REVIEWS, {});
    return overlayLocalReviews(merged, reviewMap);
  }

  function updateCachedItem(updatedItem) {
    const cached = store.getJson(KEYS.ITEMS_CACHE, null);
    if (!Array.isArray(cached)) return;
    const next = cached.map((it) => (it.id === updatedItem.id ? updatedItem : it));
    store.setJson(KEYS.ITEMS_CACHE, next);
  }

  function enqueuePendingReview(id, reviewedDate) {
    const pending = store.getJson(KEYS.PENDING_REVIEWS, []);
    const list = Array.isArray(pending) ? pending.slice() : [];
    const exists = list.some((entry) => entry?.id === id && entry?.reviewedDate === reviewedDate);
    if (!exists) {
      list.push({ id, reviewedDate });
      while (list.length > CONFIG.MAX_PENDING_REVIEWS) {
        list.shift();
      }
      store.setJson(KEYS.PENDING_REVIEWS, list);
    }
  }

  return {
    getMode,

    async loadConfig() {
      const cachedRaw = store.getJson(KEYS.CONFIG_CACHE, null);
      if (getMode() === "remote") {
        try {
          const remoteRaw = await api.getConfig();
          const config = normalizeConfig(remoteRaw);
          store.setJson(KEYS.CONFIG_CACHE, config);
          return { config, source: "remote", authError: false };
        } catch (err) {
          const authError = err?.code === "unauthorized";
          if (cachedRaw) {
            return { config: normalizeConfig(cachedRaw), source: "cache", authError };
          }
          return { config: normalizeConfig(), source: "default", authError };
        }
      }
      if (cachedRaw) {
        return { config: normalizeConfig(cachedRaw), source: "cache", authError: false };
      }
      return { config: normalizeConfig(), source: "default", authError: false };
    },

    async loadItems() {
      if (getMode() === "remote") {
        try {
          const items = await api.getEnglishItems();
          store.setJson(KEYS.ITEMS_CACHE, items);
          return { items, source: "notion", authError: false };
        } catch (err) {
          const authError = err?.code === "unauthorized";
          const cached = store.getJson(KEYS.ITEMS_CACHE, null);
          if (Array.isArray(cached) && cached.length > 0) {
            return { items: cached, source: "cache", authError };
          }
          const demo = await loadDemoItems();
          return { items: demo, source: "demo", authError };
        }
      }
      const demo = await loadDemoItems();
      return { items: demo, source: "demo", authError: false };
    },

    async recordReview(item, outcome) {
      if (!item || !item.id) {
        throw new Error("Invalid item");
      }
      if (outcome === "again") {
        return { item, alreadyReviewedToday: false, queued: false };
      }

      const todayKst = getKstDateString(now());

      if (getMode() !== "remote" || isLocalOnlyId(item.id)) {
        const applied = applyLocalKnow(item, todayKst);
        const reviewMap = store.getJson(KEYS.LOCAL_REVIEWS, {}) || {};
        reviewMap[item.id] = {
          reviewCount: applied.item.reviewCount,
          lastReviewedAt: applied.item.lastReviewedAt,
        };
        store.setJson(KEYS.LOCAL_REVIEWS, reviewMap);
        return { item: applied.item, alreadyReviewedToday: applied.alreadyReviewedToday, queued: false };
      }

      try {
        const res = await api.reviewEnglishItem(item.id, "know", todayKst);
        const updated = {
          ...item,
          reviewCount: typeof res?.reviewCount === "number" ? res.reviewCount : item.reviewCount,
          lastReviewedAt: typeof res?.lastReviewedAt === "string" ? res.lastReviewedAt : todayKst,
          mastery: typeof res?.mastery === "string" ? res.mastery : formatMasteryLabel(res?.reviewCount ?? 0),
        };
        updateCachedItem(updated);
        return {
          item: updated,
          alreadyReviewedToday: Boolean(res?.alreadyReviewedToday),
          queued: false,
        };
      } catch (err) {
        if (err?.code === "bad_request" || err?.code === "forbidden" || err?.code === "not_found") {
          throw err;
        }
        const applied = applyLocalKnow(item, todayKst);
        enqueuePendingReview(item.id, todayKst);
        updateCachedItem(applied.item);
        return {
          item: applied.item,
          alreadyReviewedToday: applied.alreadyReviewedToday,
          queued: true,
        };
      }
    },

    async flushPendingReviews() {
      if (getMode() !== "remote") {
        return { flushed: 0, remaining: 0 };
      }
      const pending = store.getJson(KEYS.PENDING_REVIEWS, []);
      if (!Array.isArray(pending) || pending.length === 0) {
        return { flushed: 0, remaining: 0 };
      }

      const kept = [];
      let flushed = 0;

      for (const entry of pending) {
        if (!entry?.id || !entry?.reviewedDate) continue;
        try {
          await api.reviewEnglishItem(entry.id, "know", entry.reviewedDate);
          flushed += 1;
        } catch (err) {
          if (err?.code === "bad_request" || err?.code === "forbidden" || err?.code === "not_found") {
            continue;
          }
          kept.push(entry);
        }
      }

      store.setJson(KEYS.PENDING_REVIEWS, kept);
      return { flushed, remaining: kept.length };
    },

    async analyze(payload, opts) {
      if (getMode() !== "remote") {
        throw new ApiError(0, "demo", "Demo mode cannot analyze");
      }
      return api.analyze(payload, opts);
    },

    async saveItems(candidates = []) {
      if (getMode() === "remote") {
        return api.saveEnglishItems(candidates);
      }

      const existing = await loadDemoItems();
      const existingByTerm = new Map();
      for (const it of existing) {
        const key = String(it?.term || "").trim().toLowerCase();
        if (key && !existingByTerm.has(key)) {
          existingByTerm.set(key, it);
        }
      }

      const localItems = store.getJson(KEYS.LOCAL_ITEMS, []);
      const nextLocal = Array.isArray(localItems) ? localItems.slice() : [];
      const seenBatch = new Set();
      const results = [];
      let createdCount = 0;
      let deduplicatedCount = 0;
      const nowDate = now();

      candidates.forEach((raw, idx) => {
        const term = String(raw?.term || "").trim();
        const meaning = String(raw?.meaning || "").trim();
        if (!term || !meaning) return;
        const norm = term.toLowerCase();
        if (seenBatch.has(norm)) return;
        seenBatch.add(norm);

        const found = existingByTerm.get(norm);
        if (found) {
          deduplicatedCount += 1;
          results.push({ ...found, deduplicated: true });
          return;
        }

        const created = {
          id: `local-${nowDate.getTime()}-${idx}`,
          term,
          meaning,
          nuance: String(raw?.nuance || "").trim(),
          example: String(raw?.example || "").trim(),
          exampleKo: String(raw?.exampleKo || "").trim(),
          unit: normalizeUnit(raw?.unit, "직접 추가"),
          source: String(raw?.source || "").trim() || "직접 추가",
          mastery: "새 표현",
          lastReviewedAt: "",
          reviewCount: 0,
          createdTime: nowDate.toISOString(),
        };
        nextLocal.unshift(created);
        existingByTerm.set(norm, created);
        createdCount += 1;
        results.push({ ...created, deduplicated: false });
      });

      store.setJson(KEYS.LOCAL_ITEMS, nextLocal);
      return { items: results, createdCount, deduplicatedCount };
    },
  };
}
