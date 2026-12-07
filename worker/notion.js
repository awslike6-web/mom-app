import { getKstDateString, isValidPageId, isValidYmd, normalizeId, sanitizeText } from "./security.js";

export const NOTION_API_BASE = "https://api.notion.com/v1";
export const NOTION_VERSION = "2022-06-28";
export const MAX_PAGINATION_LOOPS = 20;
export const ALLOWED_UNITS = ["직접 추가", "제미나이 회화", "일상 표현", "캡처 분석"];
export const MASTERY_TARGET_COUNT = 5;
export const MAX_BATCH_CREATE = 5;

export class ValidationError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "ValidationError";
    this.status = status;
  }
}

export function formatMasteryLabel(reviewCount) {
  const count = Number.isFinite(reviewCount) ? Math.max(0, Math.floor(reviewCount)) : 0;
  if (count <= 0) return "새 표현";
  if (count >= MASTERY_TARGET_COUNT) return "익힘 완료";
  return `복습 중 (${count}/${MASTERY_TARGET_COUNT})`;
}

export function normalizeUnit(unit, fallback = "직접 추가") {
  const clean = sanitizeText(unit, 40);
  if (ALLOWED_UNITS.includes(clean)) return clean;
  return ALLOWED_UNITS.includes(fallback) ? fallback : "직접 추가";
}

function extractPlainText(richTextArr) {
  if (!Array.isArray(richTextArr)) return "";
  return richTextArr.map((t) => t?.plain_text || "").join("").trim();
}

function clampNumber(val, min, max, fallback) {
  if (typeof val !== "number" || Number.isNaN(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

function richTextProp(value, maxLen = 1500) {
  const text = sanitizeText(value, maxLen);
  return { rich_text: text ? [{ text: { content: text } }] : [] };
}

/**
 * Calls the Notion REST API using Notion-Version 2022-06-28 and masks upstream error details.
 */
export async function callNotion(env, endpoint, options = {}, fetchImpl = fetch) {
  const res = await fetchImpl(`${NOTION_API_BASE}${endpoint}`, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  if (!res.ok) {
    const err = new Error("UPSTREAM_ERROR");
    err.upstreamStatus = res.status;
    throw err;
  }
  return res.json();
}

export function mapConfigPage(page) {
  const props = page?.properties || {};
  const activeTabsRaw = Array.isArray(props["[공통] 활성 탭"]?.multi_select)
    ? props["[공통] 활성 탭"].multi_select.map((opt) => sanitizeText(opt?.name, 30)).filter(Boolean)
    : [];

  return {
    configName: extractPlainText(props["설정 이름"]?.title) || "기본 설정",
    appTitle: extractPlainText(props["[공통] 앱 제목"]?.rich_text) || "생활 비서",
    activeTabs: activeTabsRaw.length ? activeTabsRaw : ["영어"],
    fontScale: clampNumber(props["[공통] 글씨 배율"]?.number, 0.8, 2.0, 1.2),
    ttsRate: clampNumber(props["[영어] TTS 배속"]?.number, 0.5, 1.5, 0.85),
    dailyLimit: Math.round(clampNumber(props["[영어] 하루 문항 수"]?.number, 1, 20, 5)),
    farmRegion: extractPlainText(props["[농사] 지역"]?.rich_text) || "",
    stockWatchlist: extractPlainText(props["[주식] 관심 종목"]?.rich_text),
  };
}

export function mapEnglishPage(page) {
  const props = page?.properties || {};
  const rawCount = props["복습 횟수"]?.number;
  const reviewCount = typeof rawCount === "number" && !Number.isNaN(rawCount)
    ? Math.max(0, Math.floor(rawCount))
    : 0;
  const lastReviewedAt = typeof props["마지막 복습일"]?.date?.start === "string"
    ? props["마지막 복습일"].date.start.slice(0, 10)
    : "";
  const masteryText = extractPlainText(props["숙련도"]?.rich_text);

  return {
    id: page.id,
    term: extractPlainText(props["표현 / 개념"]?.title),
    meaning: extractPlainText(props["핵심 뜻"]?.rich_text),
    nuance: extractPlainText(props["뉘앙스"]?.rich_text),
    example: extractPlainText(props["예문"]?.rich_text),
    exampleKo: extractPlainText(props["예문 해석"]?.rich_text),
    unit: props["단원"]?.select?.name || "일상 표현",
    source: extractPlainText(props["출처"]?.rich_text),
    mastery: masteryText || formatMasteryLabel(reviewCount),
    lastReviewedAt,
    reviewCount,
    createdTime: page.created_time || "",
  };
}

/**
 * Fetches the remote configuration row from the 운영 설정 Notion DB.
 */
export async function fetchConfig(env, fetchImpl = fetch) {
  const dbId = normalizeId(env.NOTION_CONFIG_DB_ID);
  const data = await callNotion(
    env,
    `/databases/${dbId}/query`,
    {
      method: "POST",
      body: {
        page_size: 10,
        sorts: [{ timestamp: "created_time", direction: "ascending" }],
      },
    },
    fetchImpl
  );

  const activeRows = (data.results || []).filter((p) => !p.archived && !p.in_trash);
  const preferred =
    activeRows.find((p) => extractPlainText(p?.properties?.["설정 이름"]?.title) === "기본 설정") ||
    activeRows[0];

  return preferred ? mapConfigPage(preferred) : mapConfigPage(null);
}

/**
 * Fetches all active English review items from Notion using cursor pagination.
 */
export async function fetchEnglishItems(env, fetchImpl = fetch) {
  const dbId = normalizeId(env.NOTION_ENGLISH_DB_ID);
  const items = [];
  let startCursor = undefined;

  for (let loop = 0; loop < MAX_PAGINATION_LOOPS; loop += 1) {
    const body = {
      page_size: 100,
      sorts: [{ timestamp: "created_time", direction: "descending" }],
    };
    if (startCursor) body.start_cursor = startCursor;

    const data = await callNotion(
      env,
      `/databases/${dbId}/query`,
      { method: "POST", body },
      fetchImpl
    );

    for (const page of data.results || []) {
      if (page.archived || page.in_trash) continue;
      const mapped = mapEnglishPage(page);
      if (!mapped.term && !mapped.meaning && !mapped.example) continue;
      items.push(mapped);
    }

    if (!data.has_more || !data.next_cursor) break;
    startCursor = data.next_cursor;
  }

  return items;
}

/**
 * Checks if an expression with the same normalized title already exists in the English DB.
 */
export async function findExistingByTerm(env, term, fetchImpl = fetch) {
  const dbId = normalizeId(env.NOTION_ENGLISH_DB_ID);
  const cleanTerm = sanitizeText(term, 300);
  if (!cleanTerm) return null;

  const data = await callNotion(
    env,
    `/databases/${dbId}/query`,
    {
      method: "POST",
      body: {
        filter: {
          property: "표현 / 개념",
          title: { equals: cleanTerm },
        },
        page_size: 5,
      },
    },
    fetchImpl
  );

  const targetNorm = cleanTerm.toLowerCase();
  for (const page of data.results || []) {
    if (page.archived || page.in_trash) continue;
    const mapped = mapEnglishPage(page);
    if (mapped.term.trim().toLowerCase() === targetNorm) {
      return mapped;
    }
  }
  return null;
}

/**
 * Creates 1..5 English review items in Notion, skipping duplicates within batch or already in DB.
 */
export async function createEnglishItems(env, rawItems, fetchImpl = fetch) {
  const inputList = Array.isArray(rawItems) ? rawItems : [rawItems];
  if (inputList.length === 0 || inputList.length > MAX_BATCH_CREATE) {
    throw new ValidationError(400, `Items must contain between 1 and ${MAX_BATCH_CREATE} entries`);
  }

  const dbId = normalizeId(env.NOTION_ENGLISH_DB_ID);
  const seenTerms = new Set();
  const normalizedQueue = [];

  for (const raw of inputList) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ValidationError(400, "Each item must be an object");
    }
    const term = sanitizeText(raw.term, 300);
    const meaning = sanitizeText(raw.meaning, 600);
    if (!term || !meaning) {
      throw new ValidationError(400, "Both term and meaning are required");
    }
    const normKey = term.toLowerCase();
    if (seenTerms.has(normKey)) continue;
    seenTerms.add(normKey);

    normalizedQueue.push({
      term,
      meaning,
      nuance: sanitizeText(raw.nuance, 1200),
      example: sanitizeText(raw.example, 1200),
      exampleKo: sanitizeText(raw.exampleKo, 1200),
      unit: normalizeUnit(raw.unit, "직접 추가"),
      source: sanitizeText(raw.source, 200) || "직접 추가",
    });
  }

  const results = [];
  let createdCount = 0;
  let deduplicatedCount = 0;

  for (const item of normalizedQueue) {
    const existing = await findExistingByTerm(env, item.term, fetchImpl);
    if (existing) {
      deduplicatedCount += 1;
      results.push({ ...existing, deduplicated: true });
      continue;
    }

    const createdPage = await callNotion(
      env,
      "/pages",
      {
        method: "POST",
        body: {
          parent: { database_id: dbId },
          properties: {
            "표현 / 개념": { title: [{ text: { content: item.term } }] },
            "핵심 뜻": richTextProp(item.meaning, 600),
            "뉘앙스": richTextProp(item.nuance, 1200),
            "예문": richTextProp(item.example, 1200),
            "예문 해석": richTextProp(item.exampleKo, 1200),
            "단원": { select: { name: item.unit } },
            "출처": richTextProp(item.source, 200),
            "숙련도": richTextProp("새 표현", 60),
            "복습 횟수": { number: 0 },
          },
        },
      },
      fetchImpl
    );

    createdCount += 1;
    results.push({ ...mapEnglishPage(createdPage), deduplicated: false });
  }

  return { items: results, createdCount, deduplicatedCount };
}

/**
 * Records a review outcome ("know" | "again") with parent DB ownership check and same-day idempotency.
 */
export async function updateEnglishReview(env, pageId, payload, fetchImpl = fetch) {
  if (!isValidPageId(pageId)) {
    throw new ValidationError(400, "Invalid item ID");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ValidationError(400, "Invalid request payload");
  }

  const allowedKeys = new Set(["outcome", "reviewedDate"]);
  for (const key of Object.keys(payload)) {
    if (!allowedKeys.has(key)) {
      throw new ValidationError(400, "Unsupported payload field");
    }
  }

  const outcome = typeof payload.outcome === "string" ? payload.outcome.trim() : "";
  if (outcome !== "know" && outcome !== "again") {
    throw new ValidationError(400, "Outcome must be 'know' or 'again'");
  }

  let reviewedDate = getKstDateString();
  if (payload.reviewedDate !== undefined && payload.reviewedDate !== null && payload.reviewedDate !== "") {
    if (!isValidYmd(payload.reviewedDate)) {
      throw new ValidationError(400, "Invalid reviewedDate format (YYYY-MM-DD)");
    }
    reviewedDate = payload.reviewedDate.trim();
  }

  let page;
  try {
    page = await callNotion(env, `/pages/${encodeURIComponent(pageId)}`, { method: "GET" }, fetchImpl);
  } catch (err) {
    if (err.upstreamStatus === 404) {
      throw new ValidationError(404, "Item not found");
    }
    throw err;
  }

  const targetDbId = normalizeId(env.NOTION_ENGLISH_DB_ID);
  const pageDbId = page?.parent?.type === "database_id" ? normalizeId(page.parent.database_id) : "";
  if (!pageDbId || pageDbId !== targetDbId || page.archived || page.in_trash) {
    throw new ValidationError(403, "Forbidden target page");
  }

  const existing = mapEnglishPage(page);
  if (outcome === "again") {
    return {
      ok: true,
      id: pageId,
      outcome: "again",
      alreadyReviewedToday: false,
      reviewCount: existing.reviewCount,
      lastReviewedAt: existing.lastReviewedAt,
      mastery: existing.mastery || formatMasteryLabel(existing.reviewCount),
    };
  }

  if (existing.lastReviewedAt === reviewedDate) {
    return {
      ok: true,
      id: pageId,
      outcome: "know",
      alreadyReviewedToday: true,
      reviewCount: existing.reviewCount,
      lastReviewedAt: existing.lastReviewedAt,
      mastery: existing.mastery || formatMasteryLabel(existing.reviewCount),
    };
  }

  const nextCount = existing.reviewCount + 1;
  const nextMastery = formatMasteryLabel(nextCount);

  await callNotion(
    env,
    `/pages/${encodeURIComponent(pageId)}`,
    {
      method: "PATCH",
      body: {
        properties: {
          "복습 횟수": { number: nextCount },
          "마지막 복습일": { date: { start: reviewedDate } },
          "숙련도": richTextProp(nextMastery, 60),
        },
      },
    },
    fetchImpl
  );

  return {
    ok: true,
    id: pageId,
    outcome: "know",
    alreadyReviewedToday: false,
    reviewCount: nextCount,
    lastReviewedAt: reviewedDate,
    mastery: nextMastery,
  };
}
