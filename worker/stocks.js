import { MAX_TEXT_LENGTH, invokeGeminiStructured, parseImagePayload } from "./analyzer.js";
import { MAX_PAGINATION_LOOPS, ValidationError, callNotion } from "./notion.js";
import { getKstIsoString, isValidPageId, normalizeId, sanitizeText } from "./security.js";
import {
  SAFETY_DISCLAIMER,
  evaluateStockRisk,
  fetchStockNews,
  fetchStockQuote,
  normalizeTicker,
  sanitizeHttpUrl,
  searchStocks,
} from "./stocks_provider.js";

export const BRIEFING_CACHE_TTL_MS = 4 * 60 * 60 * 1000;
export const BRIEFING_CACHE_MAX_LEN = 1800;

const ALLOWED_MARKETS = new Set(["국내", "미국"]);
const ALLOWED_GROUPS = new Set(["보유", "관심"]);
const NO_CLEAR_NEWS_LINE = "최근 눈에 띄는 개별 뉴스는 없으며, 시장 전체 흐름에 따라 움직이고 있습니다.";

const BRIEFING_SYSTEM_INSTRUCTION = [
  "당신은 한국인 어르신(어머님)께 주식 소식을 쉽고 다정하게 풀어 드리는 금융 도우미입니다.",
  "규칙:",
  "1) 쉬운 한국어 존댓말(~해요체)로 설명하고, 어려운 금융 용어는 쉬운 말로 풀어 주세요.",
  "2) 전달된 최근 뉴스 헤드라인에 뚜렷한 주가 변동 원인이 없으면 절대 지어내지 말고,",
  `   반드시 '${NO_CLEAR_NEWS_LINE}'를 포함해 주세요.`,
  "3) 매수, 매도, 목표가, 추천, 저가 매수 등 투자 권유 표현은 절대 쓰지 마세요.",
  "4) summary3Lines는 정확히 3문장 이내의 배열, oneLine은 45자 이내 한 줄 요약으로 작성하세요.",
  "5) terms에는 어르신이 어려워할 만한 용어 1~2개만 { word, easy }로 넣으세요.",
].join("\n");

const TERMS_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: { word: { type: "string" }, easy: { type: "string" } },
    required: ["word", "easy"],
  },
};

const BRIEFING_SCHEMA = {
  type: "object",
  properties: {
    oneLine: { type: "string" },
    summary3Lines: { type: "array", items: { type: "string" } },
    terms: TERMS_SCHEMA,
  },
  required: ["oneLine", "summary3Lines", "terms"],
};

const EXPLAIN_SYSTEM_INSTRUCTION = [
  "당신은 한국인 어르신(어머님)이 올려 주신 증권사 화면 캡처나 질문을 쉽게 풀어 주는 도우미입니다.",
  "규칙:",
  "1) 쉬운 한국어 존댓말(~해요체)로 핵심만 3줄로 정리하세요.",
  "2) 화면이나 글에 나온 금융 용어 1~2개를 terms 배열({ word, easy })로 쉽게 설명하세요.",
  "3) 매수/매도/목표가 추천이나 투자 권유는 절대 하지 마세요.",
  "4) 화면에 개인 계좌번호나 금액이 보여도 답에 그대로 옮겨 적지 마세요.",
  "5) caution에는 어르신이 꼭 한 번 더 확인하실 주의점을 1문장으로 적으세요.",
].join("\n");

const EXPLAIN_SCHEMA = {
  type: "object",
  properties: {
    summary3Lines: { type: "array", items: { type: "string" } },
    terms: TERMS_SCHEMA,
    caution: { type: "string" },
  },
  required: ["summary3Lines", "terms", "caution"],
};

function normalizeTerms(rawTerms, easyMax = 160) {
  if (!Array.isArray(rawTerms)) return [];
  return rawTerms
    .filter((t) => t && t.word && t.easy)
    .slice(0, 2)
    .map((t) => ({ word: sanitizeText(t.word, 40), easy: sanitizeText(t.easy, easyMax) }));
}

function normalizeSummaryLines(rawLines, maxLen = 220) {
  if (!Array.isArray(rawLines)) return [];
  return rawLines.map((s) => sanitizeText(s, maxLen)).filter(Boolean).slice(0, 3);
}

function requireStocksDb(env) {
  const dbId = normalizeId(env?.NOTION_STOCKS_DB_ID);
  if (!env?.NOTION_TOKEN || !dbId) {
    throw new ValidationError(503, "주식 관심종목 저장소가 아직 준비되지 않았어요.");
  }
  return dbId;
}

function requireLlmKey(env) {
  if (!env?.LLM_API_KEY) {
    throw new ValidationError(503, "AI 풀이 기능이 아직 준비되지 않았어요.");
  }
}

function extractPlainText(richTextArr) {
  if (!Array.isArray(richTextArr)) return "";
  return richTextArr.map((t) => t?.plain_text || "").join("").trim();
}

function richTextProp(value, maxLen = 1800) {
  const text = sanitizeText(value, maxLen);
  return { rich_text: text ? [{ text: { content: text } }] : [] };
}

/**
 * Checks whether a stored KST briefing timestamp is within the 4-hour cache TTL.
 */
export function isBriefingCacheFresh(briefingAt, nowMs = Date.now()) {
  if (typeof briefingAt !== "string" || !briefingAt.trim()) return false;
  const ts = Date.parse(briefingAt.trim());
  if (!Number.isFinite(ts)) return false;
  const age = nowMs - ts;
  return age >= 0 && age < BRIEFING_CACHE_TTL_MS;
}

/**
 * Serializes briefing cache JSON safely under Notion's 2,000-char limit (<= 1,800 chars).
 */
export function serializeBriefingCache(payload, maxLen = BRIEFING_CACHE_MAX_LEN) {
  const cleanNews = (Array.isArray(payload?.news) ? payload.news : []).slice(0, 5).map((n) => ({
    title: sanitizeText(n?.title, 120),
    source: sanitizeText(n?.source, 40),
    link: sanitizeHttpUrl(n?.link, 200),
    pubDate: sanitizeText(n?.pubDate, 40),
  }));
  const cleanTerms = normalizeTerms(payload?.terms, 160);
  const cleanSummary = normalizeSummaryLines(payload?.summary3Lines, 220);
  const cleanReasons = (Array.isArray(payload?.riskReasons) ? payload.riskReasons : [])
    .slice(0, 3).map((r) => sanitizeText(r, 140)).filter(Boolean);

  const cacheObj = {
    summary3Lines: cleanSummary,
    oneLine: sanitizeText(payload?.oneLine, 120),
    terms: cleanTerms,
    riskLevel: sanitizeText(payload?.riskLevel, 20) || "safe",
    riskReasons: cleanReasons,
    news: cleanNews,
  };

  let serialized = JSON.stringify(cacheObj);
  if (serialized.length <= maxLen) return serialized;

  cacheObj.news = cleanNews.slice(0, 3).map((n) => ({ title: n.title, source: n.source }));
  if ((serialized = JSON.stringify(cacheObj)).length <= maxLen) return serialized;

  cacheObj.news = [];
  if ((serialized = JSON.stringify(cacheObj)).length <= maxLen) return serialized;

  cacheObj.terms = cacheObj.terms.map((t) => ({ word: sanitizeText(t.word, 30), easy: sanitizeText(t.easy, 90) }));
  cacheObj.summary3Lines = cacheObj.summary3Lines.map((s) => sanitizeText(s, 140));
  cacheObj.riskReasons = cacheObj.riskReasons.slice(0, 2).map((r) => sanitizeText(r, 90));
  cacheObj.oneLine = sanitizeText(cacheObj.oneLine, 80);
  if ((serialized = JSON.stringify(cacheObj)).length <= maxLen) return serialized;

  return JSON.stringify({
    summary3Lines: cacheObj.summary3Lines.slice(0, 2).map((s) => sanitizeText(s, 90)),
    oneLine: sanitizeText(cacheObj.oneLine, 60),
    terms: [],
    riskLevel: cacheObj.riskLevel,
    riskReasons: cacheObj.riskReasons.slice(0, 1).map((r) => sanitizeText(r, 80)),
    news: [],
  }).slice(0, maxLen);
}

/**
 * Parses a stored briefing cache JSON string safely.
 */
export function parseBriefingCache(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return {
      summary3Lines: Array.isArray(parsed.summary3Lines) ? parsed.summary3Lines.filter(Boolean) : [],
      oneLine: sanitizeText(parsed.oneLine, 200),
      terms: Array.isArray(parsed.terms) ? parsed.terms : [],
      riskLevel: sanitizeText(parsed.riskLevel, 20) || "safe",
      riskReasons: Array.isArray(parsed.riskReasons) ? parsed.riskReasons.filter(Boolean) : [],
      news: Array.isArray(parsed.news) ? parsed.news : [],
    };
  } catch {
    return null;
  }
}

/**
 * Maps a Notion 주식 관심종목 page into the normalized stock record.
 */
export function mapStockPage(page) {
  const props = page?.properties || {};
  const marketRaw = props["시장"]?.select?.name || "국내";
  const market = ALLOWED_MARKETS.has(marketRaw) ? marketRaw : "국내";
  const groupRaw = props["구분"]?.select?.name || "관심";
  const group = ALLOWED_GROUPS.has(groupRaw) ? groupRaw : "관심";
  const rawTicker = extractPlainText(props["티커"]?.rich_text);

  return {
    id: page.id,
    name: extractPlainText(props["종목명"]?.title),
    ticker: normalizeTicker(rawTicker, market) || rawTicker,
    market,
    group,
    memo: extractPlainText(props["한줄 메모"]?.rich_text),
    active: props["활성"]?.checkbox !== false,
    recentBriefingRaw: extractPlainText(props["최근 브리핑"]?.rich_text),
    briefingAt: extractPlainText(props["브리핑 시각"]?.rich_text),
    createdTime: page.created_time || "",
  };
}

async function fetchOwnedStockPage(env, pageId, fetchImpl) {
  if (!isValidPageId(pageId)) {
    throw new ValidationError(400, "올바르지 않은 종목 ID입니다.");
  }
  const targetDbId = requireStocksDb(env);
  let page;
  try {
    page = await callNotion(env, `/pages/${encodeURIComponent(pageId)}`, { method: "GET" }, fetchImpl);
  } catch (err) {
    if (err.upstreamStatus === 404) {
      throw new ValidationError(404, "종목을 찾을 수 없어요.");
    }
    throw err;
  }

  const pageDbId = page?.parent?.type === "database_id" ? normalizeId(page.parent.database_id) : "";
  if (!pageDbId || pageDbId !== targetDbId || page.archived || page.in_trash) {
    throw new ValidationError(403, "접근할 수 없는 종목입니다.");
  }
  return page;
}

async function fetchActiveStockRows(env, fetchImpl) {
  const dbId = requireStocksDb(env);
  const rows = [];
  let startCursor = undefined;

  for (let loop = 0; loop < MAX_PAGINATION_LOOPS; loop += 1) {
    const body = {
      filter: { property: "활성", checkbox: { equals: true } },
      page_size: 100,
      sorts: [{ timestamp: "created_time", direction: "ascending" }],
    };
    if (startCursor) body.start_cursor = startCursor;

    const data = await callNotion(env, `/databases/${dbId}/query`, { method: "POST", body }, fetchImpl);
    for (const page of data.results || []) {
      if (page.archived || page.in_trash) continue;
      const mapped = mapStockPage(page);
      if (!mapped.active || !mapped.ticker) continue;
      rows.push(mapped);
    }

    if (!data.has_more || !data.next_cursor) break;
    startCursor = data.next_cursor;
  }
  return rows;
}

async function findExistingStockByTicker(env, ticker, market, fetchImpl) {
  const dbId = requireStocksDb(env);
  const data = await callNotion(
    env,
    `/databases/${dbId}/query`,
    {
      method: "POST",
      body: {
        filter: {
          property: "티커",
          rich_text: { equals: ticker },
        },
        page_size: 10,
      },
    },
    fetchImpl
  );

  for (const page of data.results || []) {
    if (page.archived || page.in_trash) continue;
    const mapped = mapStockPage(page);
    if (mapped.ticker === ticker && mapped.market === market) {
      return mapped;
    }
  }
  return null;
}

function formatFallbackBriefing(name, quote, news) {
  const hasNews = Array.isArray(news) && news.length > 0;
  const priceLine =
    typeof quote?.price === "number"
      ? quote.market === "미국"
        ? `${name}의 현재 가격은 $${quote.price.toFixed(2)}예요.`
        : `${name}의 현재 가격은 ${quote.price.toLocaleString("ko-KR")}원이에요.`
      : `${name}의 시세 정보를 확인했어요.`;
  const changeLine =
    typeof quote?.changeRate === "number"
      ? quote.changeRate > 0
        ? `전날보다 ${quote.changeRate.toFixed(2)}% 올랐어요.`
        : quote.changeRate < 0
          ? `전날보다 ${Math.abs(quote.changeRate).toFixed(2)}% 내렸어요.`
          : "전날과 가격이 비슷해요."
      : "오늘 등락 폭을 함께 살펴보고 있어요.";
  const newsLine = hasNews
    ? `최근 3일 뉴스 제목을 보면 '${sanitizeText(news[0].title, 60)}' 소식이 있어요.`
    : NO_CLEAR_NEWS_LINE;

  return {
    oneLine: hasNews
      ? `${name}, 최근 소식과 함께 움직이고 있어요.`
      : `${name}, 시장 흐름에 따라 움직이고 있어요.`,
    summary3Lines: [priceLine, changeLine, newsLine],
    terms: [],
  };
}

function normalizeBriefingAiOutput(parsed, name, quote, news) {
  const fallback = formatFallbackBriefing(name, quote, news);
  const oneLine = sanitizeText(parsed?.oneLine, 120) || fallback.oneLine;
  const summary3Lines = normalizeSummaryLines(parsed?.summary3Lines, 220);
  const terms = normalizeTerms(parsed?.terms, 160);

  return {
    oneLine,
    summary3Lines: summary3Lines.length > 0 ? summary3Lines : fallback.summary3Lines,
    terms,
  };
}

async function generateBriefingSummary(env, name, quote, risk, news, fetchImpl) {
  const newsLines =
    news.length > 0
      ? news.map((n, i) => `${i + 1}. ${n.title}${n.source ? ` (${n.source})` : ""}`).join("\n")
      : "(최근 3일 내 관련 뉴스 없음)";

  const quoteDesc = [
    `종목명: ${name} (${quote.ticker}, ${quote.market})`,
    `현재가: ${quote.price ?? "정보 없음"} ${quote.currency || ""}`,
    `전일 대비 등락률: ${quote.changeRate ?? "정보 없음"}%`,
    `5거래일 등락률: ${quote.change5dRate ?? "정보 없음"}%`,
    `안전 신호등: ${risk.label} (${risk.easyReasons.join(" / ")})`,
  ].join("\n");

  const prompt = [
    "아래 종목 정보와 최근 3일 뉴스 제목만 바탕으로 어르신께 3줄 브리핑을 작성해 주세요.",
    "",
    quoteDesc,
    "",
    "최근 3일 뉴스 헤드라인:",
    newsLines,
  ].join("\n");

  try {
    const { parsed } = await invokeGeminiStructured(
      env,
      {
        systemInstruction: BRIEFING_SYSTEM_INSTRUCTION,
        inputBlocks: [{ type: "text", text: prompt }],
        schema: BRIEFING_SCHEMA,
        thinkingLevel: "low",
      },
      fetchImpl
    );
    return normalizeBriefingAiOutput(parsed, name, quote, news);
  } catch {
    return formatFallbackBriefing(name, quote, news);
  }
}

/**
 * GET /api/stocks/overview
 */
export async function handleStocksOverview(env, _url, fetchImpl = fetch) {
  const rows = await fetchActiveStockRows(env, fetchImpl);
  const quoteResults = await Promise.allSettled(
    rows.map((row) => fetchStockQuote(row.ticker, row.market, fetchImpl))
  );

  const items = rows.map((row, idx) => {
    const cached = parseBriefingCache(row.recentBriefingRaw);
    const quoteRes = quoteResults[idx];
    const quote = quoteRes.status === "fulfilled" ? quoteRes.value : null;
    const risk = quote
      ? evaluateStockRisk(quote, cached?.news || [])
      : { level: "unknown" };

    return {
      id: row.id,
      name: row.name || quote?.name || row.ticker,
      ticker: row.ticker,
      market: row.market,
      group: row.group,
      price: quote?.price ?? null,
      changeRate: quote?.changeRate ?? null,
      currency: quote?.currency || (row.market === "미국" ? "USD" : "KRW"),
      riskLevel: risk.level,
      oneLine: cached?.oneLine || "",
      memo: row.memo,
      briefingAt: row.briefingAt,
    };
  });

  items.sort((a, b) => {
    if (a.group !== b.group) return a.group === "보유" ? -1 : 1;
    return 0;
  });

  const holdingCount = items.filter((it) => it.group === "보유").length;
  const watchCount = items.length - holdingCount;
  const alertCount = items.filter((it) => it.riskLevel === "danger" || it.riskLevel === "caution").length;

  let summaryText = "담아 둔 종목이 아직 없어요. 아래 검색으로 안전하게 확인해 보세요.";
  if (items.length > 0) {
    const base = `총 ${items.length}종목 (보유 ${holdingCount} · 관심 ${watchCount})`;
    summaryText =
      alertCount > 0
        ? `${base} · 주의/위험 신호 ${alertCount}종목이 있어요.`
        : `${base} · 모두 큰 위험 신호 없이 차분해요.`;
  }

  return {
    updatedAt: getKstIsoString(),
    summaryText,
    items,
  };
}

/**
 * GET /api/stocks/search?q=...
 */
export async function handleStocksSearch(url, fetchImpl = fetch) {
  const q = sanitizeText(url.searchParams.get("q"), 80);
  if (!q) {
    throw new ValidationError(400, "검색할 종목 이름이나 코드를 입력해 주세요.");
  }
  const candidates = await searchStocks(q, fetchImpl);
  return { candidates };
}

/**
 * POST /api/stocks/check
 */
export async function handleStocksCheck(env, body, fetchImpl = fetch) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }
  const market = ALLOWED_MARKETS.has(body.market) ? body.market : "국내";
  const ticker = normalizeTicker(body.ticker, market);
  const name = sanitizeText(body.name, 100);
  const includeAi = Boolean(body.includeAi);

  if (!ticker) {
    throw new ValidationError(400, "종목 코드를 다시 확인해 주세요.");
  }

  const quote = await fetchStockQuote(ticker, market, fetchImpl);
  const resolvedName = name || quote.name || ticker;
  const news = await fetchStockNews(resolvedName, ticker, market, fetchImpl);
  const risk = evaluateStockRisk(quote, news);

  const response = {
    quote: {
      ...quote,
      name: resolvedName,
    },
    risk,
    news,
  };

  if (includeAi) {
    if (env?.LLM_API_KEY) {
      const ai = await generateBriefingSummary(env, resolvedName, quote, risk, news, fetchImpl);
      response.aiGuide = {
        oneLine: ai.oneLine,
        summary3Lines: ai.summary3Lines,
        terms: ai.terms,
      };
    } else {
      const fb = formatFallbackBriefing(resolvedName, quote, news);
      response.aiGuide = fb;
    }
  }

  return response;
}

/**
 * POST /api/stocks/items
 */
export async function handleAddStockItem(env, body, fetchImpl = fetch) {
  const dbId = requireStocksDb(env);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }

  const market = ALLOWED_MARKETS.has(body.market) ? body.market : "";
  if (!market) {
    throw new ValidationError(400, "시장 정보(국내/미국)를 확인해 주세요.");
  }
  if (body.memo !== undefined && body.memo !== null && typeof body.memo !== "string") {
    throw new ValidationError(400, "메모는 글자만 입력할 수 있어요.");
  }
  const ticker = normalizeTicker(body.ticker, market);
  const name = sanitizeText(body.name, 100);
  const group = ALLOWED_GROUPS.has(body.group) ? body.group : "관심";
  const memo = sanitizeText(body.memo, 300);

  if (!ticker || !name) {
    throw new ValidationError(400, "종목명과 종목 코드가 모두 필요해요.");
  }

  const existing = await findExistingStockByTicker(env, ticker, market, fetchImpl);
  if (existing) {
    if (!existing.active) {
      const props = {
        "종목명": { title: [{ text: { content: name } }] },
        "구분": { select: { name: group } },
        "활성": { checkbox: true },
      };
      if (memo) {
        props["한줄 메모"] = richTextProp(memo, 300);
      }
      const patched = await callNotion(env, `/pages/${encodeURIComponent(existing.id)}`, { method: "PATCH", body: { properties: props } }, fetchImpl);
      const item = patched?.properties
        ? mapStockPage(patched)
        : { ...existing, name, group, active: true, memo: memo || existing.memo };
      return {
        status: 200,
        data: { ok: true, restored: true, memoPreserved: !memo && Boolean(existing.memo), item },
      };
    }
    return { status: 200, data: { ok: true, restored: false, alreadyExists: true, item: existing } };
  }

  const created = await callNotion(env, "/pages", {
    method: "POST",
    body: {
      parent: { database_id: dbId },
      properties: {
        "종목명": { title: [{ text: { content: name } }] },
        "티커": richTextProp(ticker, 20),
        "시장": { select: { name: market } },
        "구분": { select: { name: group } },
        "한줄 메모": richTextProp(memo, 300),
        "활성": { checkbox: true },
      },
    },
  }, fetchImpl);

  return { status: 201, data: { ok: true, restored: false, item: mapStockPage(created) } };
}

/**
 * PATCH /api/stocks/items/:id
 */
export async function handlePatchStockItem(env, pageId, body, fetchImpl = fetch) {
  await fetchOwnedStockPage(env, pageId, fetchImpl);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }

  const allowedKeys = new Set(["memo", "group"]);
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      throw new ValidationError(400, "수정할 수 없는 항목이 들어 있어요.");
    }
  }

  const properties = {};
  if (Object.hasOwn(body, "memo")) {
    if (body.memo !== null && typeof body.memo !== "string") {
      throw new ValidationError(400, "메모는 글자만 입력할 수 있어요.");
    }
    properties["한줄 메모"] = richTextProp(body.memo, 300);
  }
  if (Object.hasOwn(body, "group")) {
    if (!ALLOWED_GROUPS.has(body.group)) {
      throw new ValidationError(400, "구분은 '보유' 또는 '관심'만 선택할 수 있어요.");
    }
    properties["구분"] = { select: { name: body.group } };
  }

  if (Object.keys(properties).length === 0) {
    throw new ValidationError(400, "변경할 내용을 입력해 주세요.");
  }

  await callNotion(env, `/pages/${encodeURIComponent(pageId)}`, { method: "PATCH", body: { properties } }, fetchImpl);
  return { ok: true, id: pageId };
}

/**
 * DELETE /api/stocks/items/:id (Soft-delete: 활성=false)
 */
export async function handleDeleteStockItem(env, pageId, fetchImpl = fetch) {
  await fetchOwnedStockPage(env, pageId, fetchImpl);
  await callNotion(env, `/pages/${encodeURIComponent(pageId)}`, {
    method: "PATCH",
    body: { properties: { "활성": { checkbox: false } } },
  }, fetchImpl);
  return { ok: true, id: pageId };
}

/**
 * POST /api/stocks/briefing
 */
export async function handleStockBriefing(env, body, fetchImpl = fetch) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }
  const pageId = sanitizeText(body.id, 60);
  const forceRefresh = Boolean(body.forceRefresh);
  const page = await fetchOwnedStockPage(env, pageId, fetchImpl);
  const item = mapStockPage(page);
  const cached = parseBriefingCache(item.recentBriefingRaw);

  if (!forceRefresh && cached && isBriefingCacheFresh(item.briefingAt)) {
    let liveQuote = null;
    try {
      liveQuote = await fetchStockQuote(item.ticker, item.market, fetchImpl);
    } catch {
      liveQuote = null;
    }
    const liveRisk = evaluateStockRisk(liveQuote, cached.news);
    return {
      risk: liveRisk,
      oneLine: cached.oneLine,
      summary3Lines: cached.summary3Lines,
      terms: cached.terms,
      news: cached.news,
      cachedAt: item.briefingAt,
      fromCache: true,
    };
  }

  requireLlmKey(env);

  let quote = null;
  let quoteFetched = false;
  try {
    quote = await fetchStockQuote(item.ticker, item.market, fetchImpl);
    quoteFetched = true;
  } catch {
    quote = {
      name: item.name,
      ticker: item.ticker,
      market: item.market,
      currency: item.market === "미국" ? "USD" : "KRW",
      price: null,
      changeRate: null,
      change5dRate: null,
      warnings: [],
    };
  }

  const news = await fetchStockNews(item.name, item.ticker, item.market, fetchImpl);
  const risk = evaluateStockRisk(quoteFetched ? quote : null, news);
  const ai = await generateBriefingSummary(env, item.name, quote, risk, news, fetchImpl);
  const cachedAt = getKstIsoString();

  if (quoteFetched) {
    const serializedCache = serializeBriefingCache({
      summary3Lines: ai.summary3Lines,
      oneLine: ai.oneLine,
      terms: ai.terms,
      riskLevel: risk.level,
      riskReasons: risk.easyReasons,
      news,
    });

    await callNotion(env, `/pages/${encodeURIComponent(pageId)}`, {
      method: "PATCH",
      body: {
        properties: {
          "최근 브리핑": richTextProp(serializedCache, BRIEFING_CACHE_MAX_LEN),
          "브리핑 시각": richTextProp(cachedAt, 40),
        },
      },
    }, fetchImpl);
  }

  return { risk, oneLine: ai.oneLine, summary3Lines: ai.summary3Lines, terms: ai.terms, news, cachedAt: quoteFetched ? cachedAt : "", fromCache: false };
}

/**
 * POST /api/stocks/explain
 */
export async function handleStockExplain(env, body, fetchImpl = fetch) {
  requireLlmKey(env);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }

  const text = sanitizeText(body.text, MAX_TEXT_LENGTH);
  const image = parseImagePayload(body.imageBase64, body.mimeType);
  if (!text && !image) {
    throw new ValidationError(400, "질문 글이나 캡처 사진 중 하나는 꼭 넣어 주세요.");
  }

  const inputBlocks = [
    {
      type: "text",
      text: text
        ? `어르신께서 올리신 주식 관련 질문·내용을 쉽게 풀어 주세요:\n\n${text}`
        : "어르신께서 올리신 주식 화면 캡처를 보고 핵심 내용을 쉽게 풀어 주세요.",
    },
  ];
  if (image) {
    inputBlocks.push({
      type: "image",
      data: image.data,
      mime_type: image.mimeType,
    });
  }

  try {
    const { parsed } = await invokeGeminiStructured(
      env,
      {
        systemInstruction: EXPLAIN_SYSTEM_INSTRUCTION,
        inputBlocks,
        schema: EXPLAIN_SCHEMA,
        thinkingLevel: "low",
      },
      fetchImpl
    );

    const summary3Lines = normalizeSummaryLines(parsed?.summary3Lines, 240);
    const terms = normalizeTerms(parsed?.terms, 160);
    const caution =
      sanitizeText(parsed?.caution, 200) ||
      "실제 거래 전에는 증권사 화면에서 종목명과 가격을 한 번 더 확인해 주세요.";

    return {
      summary3Lines:
        summary3Lines.length > 0
          ? summary3Lines
          : ["화면을 읽어 보았어요. 중요한 숫자나 문구가 흐리면 글자가 크게 보이게 다시 올려 주세요."],
      terms,
      caution,
    };
  } catch {
    return {
      summary3Lines: [
        "지금 내용을 차분히 다시 확인하고 있어요.",
        "글자가 흐리거나 너무 작으면 해당 부분만 가까이 캡처해서 올려 주세요.",
      ],
      terms: [],
      caution: "투자 판단은 꼭 본인과 가족이 함께 상의한 뒤 신중히 결정해 주세요.",
    };
  }
}
