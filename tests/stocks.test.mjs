import test from "node:test";
import assert from "node:assert/strict";

import { CONFIG } from "../js/config.js";
import { createWorkerHandler } from "../worker/index.js";
import { getKstIsoString } from "../worker/security.js";
import {
  BRIEFING_CACHE_MAX_LEN,
  isBriefingCacheFresh,
  serializeBriefingCache,
} from "../worker/stocks.js";
import {
  SAFETY_DISCLAIMER,
  evaluateStockRisk,
  fetchUsQuote,
  normalizeKoreanTicker,
  normalizeUsTicker,
  parseGoogleNewsRss,
  parseKoreanAmountToEok,
  parseNaverAutocompleteItem,
  searchStocks,
} from "../worker/stocks_provider.js";

const BASE_ENV = {
  NOTION_TOKEN: "secret_notion_test_token_12345",
  NOTION_CONFIG_DB_ID: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  NOTION_ENGLISH_DB_ID: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
  NOTION_STOCKS_DB_ID: "cccccccc-cccc-cccc-cccc-cccccccccccc",
  LLM_API_KEY: "secret_gemini_test_key_67890",
  FAMILY_ACCESS_KEY: "mom-family-key-2026",
  ALLOWED_ORIGINS: "https://example-family.github.io",
};

const ALLOWED_ORIGIN = "https://example-family.github.io";
const STOCK_PAGE_1 = "33333333-3333-3333-3333-333333333333";
const STOCK_PAGE_2 = "44444444-4444-4444-4444-444444444444";

function makeReq(path, { method = "GET", origin = ALLOWED_ORIGIN, key = BASE_ENV.FAMILY_ACCESS_KEY, body } = {}) {
  const headers = {};
  if (origin !== null) headers.Origin = origin;
  if (key !== null) headers["X-Family-Key"] = key;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return new Request(`https://mom-app-api.example.workers.dev${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function makeJsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeNotionStockPage({
  id = STOCK_PAGE_1,
  dbId = BASE_ENV.NOTION_STOCKS_DB_ID,
  name = "한빛전자",
  ticker = "000101",
  market = "국내",
  group = "보유",
  memo = "배당 확인용",
  active = true,
  recentBriefing = "",
  briefingAt = "",
} = {}) {
  return {
    id,
    archived: false,
    in_trash: false,
    created_time: "2026-12-07T01:00:00.000Z",
    parent: { type: "database_id", database_id: dbId },
    properties: {
      "종목명": { title: name ? [{ plain_text: name }] : [] },
      "티커": { rich_text: ticker ? [{ plain_text: ticker }] : [] },
      "시장": { select: { name: market } },
      "구분": { select: { name: group } },
      "한줄 메모": { rich_text: memo ? [{ plain_text: memo }] : [] },
      "활성": { checkbox: active },
      "최근 브리핑": { rich_text: recentBriefing ? [{ plain_text: recentBriefing }] : [] },
      "브리핑 시각": { rich_text: briefingAt ? [{ plain_text: briefingAt }] : [] },
    },
  };
}

test("evaluateStockRisk covers 12+ domestic and US danger, caution, and safe cases", () => {
  const baseKr = {
    name: "한빛전자",
    ticker: "000101",
    market: "국내",
    price: 72000,
    changeRate: 1.5,
    change5dRate: 3.2,
    marketCapEok: 350000,
    tradingValueEok: 2400,
    per: 14.2,
    isLossMaking: false,
    warnings: [],
  };

  // 1. Domestic safe
  const krSafe = evaluateStockRisk(baseKr, [{ title: "한빛전자, 신제품 양산 순항" }]);
  assert.equal(krSafe.level, "safe");
  assert.equal(krSafe.disclaimer, SAFETY_DISCLAIMER);

  // 2. Domestic 관리종목 -> danger
  const krAdmin = evaluateStockRisk({ ...baseKr, warnings: ["관리종목"] });
  assert.equal(krAdmin.level, "danger");
  assert.ok(krAdmin.badges.includes("관리종목"));

  // 3. Domestic 투자경고 / 거래정지 -> danger
  assert.equal(evaluateStockRisk({ ...baseKr, warnings: ["투자경고"] }).level, "danger");
  assert.equal(evaluateStockRisk({ ...baseKr, warnings: ["거래정지"] }).level, "danger");

  // 4. Domestic 동전주 (< 1,000원) -> danger
  const krPenny = evaluateStockRisk({ ...baseKr, price: 820 });
  assert.equal(krPenny.level, "danger");

  // 5. Domestic 초소형주 (< 1,000억) -> danger
  const krSmallCap = evaluateStockRisk({ ...baseKr, marketCapEok: 680 });
  assert.equal(krSmallCap.level, "danger");

  // 6. Domestic 저거래대금 (< 5억) -> danger
  const krThin = evaluateStockRisk({ ...baseKr, tradingValueEok: 3.1 });
  assert.equal(krThin.level, "danger");

  // 7. Domestic 5일 +40% 급등 -> danger
  const krSurge = evaluateStockRisk({ ...baseKr, change5dRate: 44.5 });
  assert.equal(krSurge.level, "danger");

  // 8. Domestic 투자주의 -> caution
  assert.equal(evaluateStockRisk({ ...baseKr, warnings: ["투자주의"] }).level, "caution");

  // 9. Domestic 당일 ±10% -> caution
  assert.equal(evaluateStockRisk({ ...baseKr, changeRate: -10.8 }).level, "caution");

  // 10. Domestic 적자 -> caution
  assert.equal(evaluateStockRisk({ ...baseKr, per: -12.4, isLossMaking: true }).level, "caution");

  // 11. Domestic 유상증자 뉴스 키워드 -> caution
  const krNewsCaution = evaluateStockRisk(baseKr, [{ title: "대규모 유상증자 결정에 주가 출렁" }]);
  assert.equal(krNewsCaution.level, "caution");

  // 12. US safe blue-chip
  const baseUs = {
    name: "Acme Tech Corp",
    ticker: "ACME",
    market: "미국",
    price: 182.5,
    changeRate: 1.4,
    change5dRate: 4.1,
    isLeveragedOrInverse: false,
  };
  assert.equal(evaluateStockRisk(baseUs, [{ title: "Acme announces quarterly earnings" }]).level, "safe");

  // 13. US 페니스톡 (< $5) -> danger
  assert.equal(evaluateStockRisk({ ...baseUs, price: 3.9 }).level, "danger");

  // 14. US 2~3x 레버리지·인버스 ETF -> danger
  assert.equal(evaluateStockRisk({ ...baseUs, ticker: "SQQQ", name: "ProShares UltraPro Short QQQ" }).level, "danger");
  assert.equal(evaluateStockRisk({ ...baseUs, ticker: "SOXL", name: "Direxion Daily Semiconductor Bull 3X" }).level, "danger");

  // 15. US 5일 +40% 급등 -> danger
  assert.equal(evaluateStockRisk({ ...baseUs, change5dRate: 41.0 }).level, "danger");

  // 16. US 당일 ±7% / dilution 뉴스 -> caution
  assert.equal(evaluateStockRisk({ ...baseUs, changeRate: -7.5 }).level, "caution");
  assert.equal(evaluateStockRisk(baseUs, [{ title: "Company announces secondary offering and dilution" }]).level, "caution");

  // 17. Quote unavailable -> unknown (never safe)
  assert.equal(evaluateStockRisk(null).level, "unknown");
  assert.equal(evaluateStockRisk({ market: "국내", price: null }).level, "unknown");
});

test("US quote separates daily regularMarketPreviousClose from 5-day chartPreviousClose, and RSS blocks javascript: links", async () => {
  const quote = await fetchUsQuote("ACME", async () =>
    makeJsonResponse({
      chart: {
        result: [
          {
            meta: {
              symbol: "ACME",
              shortName: "Acme Corp",
              currency: "USD",
              regularMarketPrice: 105,
              regularMarketPreviousClose: 100,
              chartPreviousClose: 80,
            },
            indicators: {
              quote: [{ close: [85, 90, 95, 100, 105], volume: [1000, 1100, 1200, 1300, 1500] }],
            },
          },
        ],
      },
    })
  );
  assert.equal(quote.changeRate, 5);
  assert.equal(quote.change5dRate, 31.25);

  const rss = parseGoogleNewsRss(
    `<rss><channel>
      <item><title>Bad Link</title><link>javascript:alert(1)</link></item>
      <item><title>Good Link</title><link>https://news.example.com/ok</link></item>
    </channel></rss>`
  );
  assert.equal(rss[0].link, "");
  assert.equal(rss[1].link, "https://news.example.com/ok");
});

test("ticker normalization, Naver/Yahoo search fallback, and Google News RSS parser", async () => {
  assert.equal(normalizeKoreanTicker("000101"), "000101");
  assert.equal(normalizeKoreanTicker("000101.KS"), "000101");
  assert.equal(normalizeKoreanTicker("ABC"), "");

  assert.equal(normalizeUsTicker("acme.o"), "ACME");
  assert.equal(normalizeUsTicker("BRK.B.N"), "BRK.B");
  assert.equal(normalizeUsTicker("SQQQ.O"), "SQQQ");

  assert.deepEqual(
    parseNaverAutocompleteItem({ name: "에이씨미", code: "ACME.O", nationCode: "USA", typeCode: "NASDAQ" }),
    { name: "에이씨미", ticker: "ACME", market: "미국", exchange: "NASDAQ" }
  );
  assert.deepEqual(
    parseNaverAutocompleteItem({ name: "한빛전자", code: "000101", nationCode: "KOR", typeCode: "KOSPI" }),
    { name: "한빛전자", ticker: "000101", market: "국내", exchange: "KOSPI" }
  );
  assert.equal(parseKoreanAmountToEok("1조 2,340억"), 12340);
  assert.equal(parseKoreanAmountToEok("450백만"), 4.5);

  // Yahoo search fallback when Naver fails
  const calledUrls = [];
  const candidates = await searchStocks("ACME", async (url) => {
    calledUrls.push(url);
    if (url.includes("ac.stock.naver.com")) {
      return new Response("error", { status: 503 });
    }
    return makeJsonResponse({
      quotes: [
        { symbol: "ACME", shortname: "Acme Corp", quoteType: "EQUITY", exchDisp: "NASDAQ" },
        { symbol: "000101.KS", shortname: "Hanbit", quoteType: "EQUITY", exchDisp: "KSC" },
      ],
    });
  });
  assert.equal(calledUrls.length, 2);
  assert.equal(candidates.length, 2);
  assert.deepEqual(candidates[0], { name: "Acme Corp", ticker: "ACME", market: "미국", exchange: "NASDAQ" });
  assert.deepEqual(candidates[1], { name: "Hanbit", ticker: "000101", market: "국내", exchange: "KOSPI" });

  // RSS parser caps at 8 and decodes CDATA / entities
  const itemsXml = Array.from({ length: 10 }, (_, i) => `
    <item>
      <title><![CDATA[뉴스 제목 &amp; 테스트 ${i + 1}]]></title>
      <link>https://news.example.com/${i + 1}</link>
      <pubDate>Mon, 07 Dec 2026 09:00:00 GMT</pubDate>
      <source>테스트일보</source>
    </item>
  `).join("");
  const parsedNews = parseGoogleNewsRss(`<rss><channel>${itemsXml}</channel></rss>`, 8);
  assert.equal(parsedNews.length, 8);
  assert.equal(parsedNews[0].title, "뉴스 제목 & 테스트 1");
  assert.equal(parsedNews[0].source, "테스트일보");
});

test("KST ISO timestamp, 4-hour briefing cache TTL, and 1,800-char safe truncation", () => {
  assert.equal(getKstIsoString(new Date("2026-12-07T15:30:00.000Z")), "2026-12-08T00:30:00+09:00");

  const baseMs = Date.parse("2026-12-07T12:00:00+09:00");
  assert.equal(isBriefingCacheFresh("2026-12-07T08:01:00+09:00", baseMs), true);
  assert.equal(isBriefingCacheFresh("2026-12-07T07:59:00+09:00", baseMs), false);
  assert.equal(isBriefingCacheFresh("", baseMs), false);

  const oversized = serializeBriefingCache({
    oneLine: "가".repeat(200),
    summary3Lines: ["나".repeat(500), "다".repeat(500), "라".repeat(500)],
    terms: [
      { word: "용어1", easy: "설명".repeat(120) },
      { word: "용어2", easy: "설명".repeat(120) },
    ],
    riskLevel: "caution",
    riskReasons: ["사유".repeat(120), "사유2".repeat(120)],
    news: Array.from({ length: 8 }, (_, i) => ({
      title: `아주 긴 뉴스 제목 ${i} ` + "마".repeat(150),
      source: "신문사",
      link: "https://example.com/" + "a".repeat(250),
      pubDate: "2026-12-07",
    })),
  });

  assert.ok(oversized.length <= BRIEFING_CACHE_MAX_LEN);
  const parsed = JSON.parse(oversized);
  assert.equal(parsed.riskLevel, "caution");
});

test("Worker /api/stocks/* handles 503 missing secret, CORS DELETE, add/soft-delete/restore preserving memo", async () => {
  const missingDbHandler = createWorkerHandler(async () => {
    throw new Error("Should not call Notion without DB ID");
  });
  const res503 = await missingDbHandler(
    makeReq("/api/stocks/overview"),
    { ...BASE_ENV, NOTION_STOCKS_DB_ID: "" }
  );
  assert.equal(res503.status, 503);
  const text503 = await res503.text();
  assert.doesNotMatch(text503, /NOTION_STOCKS_DB_ID/);

  // Malformed percent encoding returns 404 JSON cleanly instead of crashing
  const malformedRes = await missingDbHandler(makeReq("/api/stocks/items/%E0"), BASE_ENV);
  assert.equal(malformedRes.status, 404);
  const preflight = await missingDbHandler(
    makeReq(`/api/stocks/items/${STOCK_PAGE_1}`, { method: "OPTIONS", key: null }),
    BASE_ENV
  );
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("Access-Control-Allow-Methods"), /DELETE/);
  assert.equal(preflight.headers.get("Pragma"), null);

  let storedPage = null;
  const handler = createWorkerHandler(async (url, init) => {
    if (url.endsWith("/query")) {
      return makeJsonResponse({ results: storedPage ? [storedPage] : [] });
    }
    if (url.endsWith("/pages")) {
      const body = JSON.parse(init.body);
      storedPage = makeNotionStockPage({
        id: STOCK_PAGE_1,
        name: body.properties["종목명"].title[0].text.content,
        ticker: body.properties["티커"].rich_text[0].text.content,
        market: body.properties["시장"].select.name,
        group: body.properties["구분"].select.name,
        memo: body.properties["한줄 메모"].rich_text[0]?.text.content || "",
        active: body.properties["활성"].checkbox,
      });
      return makeJsonResponse(storedPage);
    }
    if (url.endsWith(`/pages/${STOCK_PAGE_1}`) && init.method === "GET") {
      return makeJsonResponse(storedPage);
    }
    if (url.endsWith(`/pages/${STOCK_PAGE_1}`) && init.method === "PATCH") {
      const body = JSON.parse(init.body);
      const props = body.properties;
      if (Object.hasOwn(props, "활성")) {
        storedPage.properties["활성"].checkbox = props["활성"].checkbox;
      }
      if (Object.hasOwn(props, "구분")) {
        storedPage.properties["구분"].select.name = props["구분"].select.name;
      }
      if (Object.hasOwn(props, "한줄 메모")) {
        storedPage.properties["한줄 메모"] = {
          rich_text: props["한줄 메모"].rich_text.map((r) => ({ plain_text: r.text.content })),
        };
      }
      return makeJsonResponse(storedPage);
    }
    throw new Error(`Unexpected ${init.method} ${url}`);
  });

  // 1) Add new stock with memo
  const addRes = await handler(
    makeReq("/api/stocks/items", {
      method: "POST",
      body: { name: "한빛전자", ticker: "000101", market: "국내", group: "보유", memo: "소중한 메모" },
    }),
    BASE_ENV
  );
  assert.equal(addRes.status, 201);
  const added = await addRes.json();
  assert.equal(added.restored, false);
  assert.equal(added.item.memo, "소중한 메모");

  // 2) Soft-delete
  const delRes = await handler(makeReq(`/api/stocks/items/${STOCK_PAGE_1}`, { method: "DELETE" }), BASE_ENV);
  assert.equal(delRes.status, 200);
  assert.equal(storedPage.properties["활성"].checkbox, false);

  // 3) Re-add without memo -> restores active=true and preserves existing memo
  const restoreRes = await handler(
    makeReq("/api/stocks/items", {
      method: "POST",
      body: { name: "한빛전자", ticker: "000101", market: "국내", group: "관심" },
    }),
    BASE_ENV
  );
  assert.equal(restoreRes.status, 200);
  const restored = await restoreRes.json();
  assert.equal(restored.restored, true);
  assert.equal(restored.item.active, true);
  assert.equal(restored.item.memo, "소중한 메모");
  assert.equal(restored.item.group, "관심");
});

test("Worker /api/stocks/check, /briefing (4h cache hit vs LLM refresh), and /explain", async () => {
  let llmCalls = 0;
  let notionPatchBody = null;
  const freshKst = getKstIsoString(new Date(Date.now() - 30 * 60 * 1000));
  const expiredKst = getKstIsoString(new Date(Date.now() - 5 * 60 * 60 * 1000));

  let currentPage = makeNotionStockPage({
    id: STOCK_PAGE_2,
    name: "한빛전자",
    ticker: "000101",
    market: "국내",
    recentBriefing: JSON.stringify({
      oneLine: "캐시된 한 줄 요약",
      summary3Lines: ["캐시 1", "캐시 2", "캐시 3"],
      terms: [{ word: "PER", easy: "이익 대비 주가 수준" }],
      riskLevel: "safe",
      riskReasons: ["큰 위험 신호 없음"],
      news: [],
    }),
    briefingAt: freshKst,
  });

  const handler = createWorkerHandler(async (url, init) => {
    if (url.includes("/api/stock/000101/basic")) {
      return makeJsonResponse({
        stockName: "한빛전자",
        closePrice: "75,000",
        fluctuationsRatio: "1.50",
        compareToPreviousPrice: { code: "2" },
      });
    }
    if (url.includes("/api/stock/000101/integration")) {
      return makeJsonResponse({
        totalInfos: [
          { code: "marketValue", value: "30조 5,000억" },
          { code: "accumulatedTradingValue", value: "5,200억" },
          { code: "per", value: "15.2배" },
        ],
      });
    }
    if (url.includes("/api/stock/000101/price")) {
      return makeJsonResponse([
        { closePrice: "75,000" },
        { closePrice: "74,000" },
        { closePrice: "73,000" },
        { closePrice: "72,500" },
        { closePrice: "72,000" },
      ]);
    }
    if (url.includes("news.google.com/rss")) {
      return new Response("<rss><channel></channel></rss>", { status: 200 });
    }
    if (url.endsWith(`/pages/${STOCK_PAGE_2}`) && init.method === "GET") {
      return makeJsonResponse(currentPage);
    }
    if (url.endsWith(`/pages/${STOCK_PAGE_2}`) && init.method === "PATCH") {
      notionPatchBody = JSON.parse(init.body);
      return makeJsonResponse(currentPage);
    }
    if (url.includes("generativelanguage.googleapis.com/v1/interactions")) {
      llmCalls += 1;
      const body = JSON.parse(init.body);
      assert.equal(init.headers["Api-Revision"], "2026-05-20");
      assert.equal(body.store, false);
      const isExplain = body.system_instruction.includes("캡처나 질문");
      return makeJsonResponse({
        steps: [
          {
            type: "model_output",
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  isExplain
                    ? {
                        summary3Lines: ["쉬운 설명 1", "쉬운 설명 2", "쉬운 설명 3"],
                        terms: [{ word: "유상증자", easy: "회사가 새 주식을 발행해 돈을 모으는 것" }],
                        caution: "목적에 따라 주가에 미치는 영향이 달라요.",
                      }
                    : {
                        oneLine: "한빛전자, 시장 흐름 속 완만한 상승세예요.",
                        summary3Lines: ["브리핑 1", "브리핑 2", "브리핑 3"],
                        terms: [{ word: "시가총액", easy: "회사 전체의 몸값" }],
                      }
                ),
              },
            ],
          },
        ],
      });
    }
    throw new Error(`Unexpected call: ${url}`);
  });

  // Check without AI makes 0 LLM calls
  const checkRes = await handler(
    makeReq("/api/stocks/check", {
      method: "POST",
      body: { name: "한빛전자", ticker: "000101", market: "국내", includeAi: false },
    }),
    BASE_ENV
  );
  assert.equal(checkRes.status, 200);
  const checkData = await checkRes.json();
  assert.equal(checkData.risk.level, "safe");
  assert.equal(checkData.aiGuide, undefined);
  assert.equal(llmCalls, 0);

  // Fresh cache hit -> 0 LLM calls
  const cacheHitRes = await handler(
    makeReq("/api/stocks/briefing", { method: "POST", body: { id: STOCK_PAGE_2 } }),
    BASE_ENV
  );
  assert.equal(cacheHitRes.status, 200);
  const cacheHit = await cacheHitRes.json();
  assert.equal(cacheHit.fromCache, true);
  assert.equal(cacheHit.oneLine, "캐시된 한 줄 요약");
  assert.equal(llmCalls, 0);

  // Expired cache -> calls Gemini and updates Notion KST timestamp
  currentPage = makeNotionStockPage({
    id: STOCK_PAGE_2,
    name: "한빛전자",
    ticker: "000101",
    market: "국내",
    recentBriefing: "{}",
    briefingAt: expiredKst,
  });
  const refreshRes = await handler(
    makeReq("/api/stocks/briefing", { method: "POST", body: { id: STOCK_PAGE_2 } }),
    BASE_ENV
  );
  assert.equal(refreshRes.status, 200);
  const refreshed = await refreshRes.json();
  assert.equal(refreshed.fromCache, false);
  assert.equal(llmCalls, 1);
  assert.match(refreshed.cachedAt, /\+09:00$/);
  assert.ok(notionPatchBody.properties["최근 브리핑"].rich_text[0].text.content.length <= BRIEFING_CACHE_MAX_LEN);

  // Explain endpoint
  const explainRes = await handler(
    makeReq("/api/stocks/explain", {
      method: "POST",
      body: { text: "유상증자가 뭔가요?", imageBase64: "data:image/jpeg;base64,ZmFrZUJhc2U2NA==" },
    }),
    BASE_ENV
  );
  assert.equal(explainRes.status, 200);
  const explained = await explainRes.json();
  assert.equal(explained.summary3Lines.length, 3);
  assert.equal(explained.terms[0].word, "유상증자");
});

test("frontend stocks modules import cleanly and cache key matches spec", async () => {
  assert.equal(CONFIG.STORAGE_KEYS.STOCKS_OVERVIEW_CACHE, "mom-app:stocks:overview");
  const modMain = await import("../js/modules/stocks.js");
  const modModal = await import("../js/modules/stocks_modal.js");
  assert.equal(typeof modMain.createStocksModule, "function");
  assert.equal(typeof modModal.openStockSearchModal, "function");
  assert.equal(typeof modModal.openStockExplainModal, "function");
});
