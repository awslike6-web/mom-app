import { CONFIG } from "./config.js";
import { parseHashParts } from "./onboarding.js";

const ENGLISH_SUBS = new Set(["today", "list", "add"]);

/**
 * Resolves enabled tab definitions in canonical CONFIG.TABS order.
 */
export function resolveEnabledTabs(activeTabs = [], tabs = CONFIG.TABS) {
  const wanted = new Set(Array.isArray(activeTabs) ? activeTabs : []);
  const enabled = tabs.filter((tab) => wanted.has(tab.key));
  if (enabled.length > 0) return enabled;
  const fallback = tabs.find((t) => t.route === "english") || tabs[0];
  return fallback ? [fallback] : [];
}

/**
 * Parses location.hash (ignoring key= params) into { tab, sub } within enabled tabs.
 */
export function parseRoute(hash = "", enabledTabs = CONFIG.TABS) {
  const { route } = parseHashParts(hash);
  const [rawTab = "", rawSub = ""] = route.split("/");

  const matchedTab = enabledTabs.find((t) => t.route === rawTab);
  const tab = matchedTab ? matchedTab.route : (enabledTabs[0]?.route || "english");

  if (tab === "english") {
    const sub = ENGLISH_SUBS.has(rawSub) ? rawSub : "today";
    return { tab, sub };
  }
  return { tab, sub: "" };
}

/**
 * Builds canonical hash string for navigation.
 */
export function buildHash(tab = "english", sub = "") {
  if (tab === "english" && sub && sub !== "today" && ENGLISH_SUBS.has(sub)) {
    return `#english/${sub}`;
  }
  return `#${tab || "english"}`;
}
