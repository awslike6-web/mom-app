import test from "node:test";
import assert from "node:assert/strict";

import { createWorkerHandler } from "../worker/index.js";
import { getKstDateString } from "../worker/security.js";

const BASE_ENV = {
  NOTION_TOKEN: "secret_notion_test_token_12345",
  NOTION_CONFIG_DB_ID: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  NOTION_ENGLISH_DB_ID: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
  LLM_API_KEY: "secret_gemini_test_key_67890",
  FAMILY_ACCESS_KEY: "mom-family-key-2026",
  ALLOWED_ORIGINS: "https://example-family.github.io",
};

const ALLOWED_ORIGIN = "https://example-family.github.io";
const PAGE_ID_1 = "11111111-1111-1111-1111-111111111111";
const PAGE_ID_2 = "22222222-2222-2222-2222-222222222222";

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

function makeNotionEnglishPage({
  id = PAGE_ID_1,
  dbId = BASE_ENV.NOTION_ENGLISH_DB_ID,
  term = "Take your time.",
  meaning = "천천히 하세요.",
  nuance = "편하게 말할 때 써요.",
  example = "No rush, take your time.",
  exampleKo = "서두르지 말고 천천히 하세요.",
  unit = "일상 표현",
  source = "직접 추가",
  mastery = "새 표현",
  lastReviewedAt = null,
  reviewCount = 0,
  archived = false,
} = {}) {
  return {
    id,
    archived,
    in_trash: false,
    created_time: "2026-12-07T01:00:00.000Z",
    parent: { type: "database_id", database_id: dbId },
    properties: {
      "표현 / 개념": { title: term ? [{ plain_text: term }] : [] },
      "핵심 뜻": { rich_text: meaning ? [{ plain_text: meaning }] : [] },
      "뉘앙스": { rich_text: nuance ? [{ plain_text: nuance }] : [] },
      "예문": { rich_text: example ? [{ plain_text: example }] : [] },
      "예문 해석": { rich_text: exampleKo ? [{ plain_text: exampleKo }] : [] },
      "단원": { select: unit ? { name: unit } : null },
      "출처": { rich_text: source ? [{ plain_text: source }] : [] },
      "숙련도": { rich_text: mastery ? [{ plain_text: mastery }] : [] },
      "마지막 복습일": { date: lastReviewedAt ? { start: lastReviewedAt } : null },
      "복습 횟수": { number: reviewCount },
    },
  };
}

test("CORS preflight allows X-Family-Key and rejects unknown origins without Pragma", async () => {
  const handler = createWorkerHandler(async () => {
    throw new Error("Should not call upstream on OPTIONS or 403");
  });

  const preflight = await handler(makeReq("/api/config", { method: "OPTIONS", key: null }), BASE_ENV);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN);
  assert.match(preflight.headers.get("Access-Control-Allow-Headers"), /X-Family-Key/);
  assert.equal(preflight.headers.get("Pragma"), null);

  const evilRes = await handler(makeReq("/api/config", { origin: "https://evil.example.com" }), BASE_ENV);
  assert.equal(evilRes.status, 403);
  assert.equal(evilRes.headers.get("Access-Control-Allow-Origin"), null);

  const badMethod = await handler(makeReq("/api/config", { method: "DELETE" }), BASE_ENV);
  assert.equal(badMethod.status, 405);
});

test("ALLOWED_ORIGINS rejects unset remote origin and ignores wildcard/path entries while allowing dev localhost", async () => {
  const handler = createWorkerHandler(async () => makeJsonResponse({ results: [] }));
  const envUnset = { ...BASE_ENV, ALLOWED_ORIGINS: "" };

  const unsetRemote = await handler(makeReq("/api/config", { method: "OPTIONS", origin: ALLOWED_ORIGIN, key: null }), envUnset);
  assert.equal(unsetRemote.status, 403);

  const localDev = await handler(makeReq("/api/config", { method: "OPTIONS", origin: "http://localhost:4173", key: null }), envUnset);
  assert.equal(localDev.status, 204);
  assert.equal(localDev.headers.get("Access-Control-Allow-Origin"), "http://localhost:4173");

  const envInvalid = { ...BASE_ENV, ALLOWED_ORIGINS: "*, https://a.com/path, https://good.example.com/" };
  const wildcardTry = await handler(makeReq("/api/config", { method: "OPTIONS", origin: "https://a.com", key: null }), envInvalid);
  assert.equal(wildcardTry.status, 403);
  const slashTry = await handler(makeReq("/api/config", { method: "OPTIONS", origin: "https://good.example.com", key: null }), envInvalid);
  assert.equal(slashTry.status, 403);
});

test("X-Family-Key authentication rejects missing or invalid keys", async () => {
  const handler = createWorkerHandler(async () => makeJsonResponse({ results: [] }));

  const missingKey = await handler(makeReq("/api/config", { key: null }), BASE_ENV);
  assert.equal(missingKey.status, 401);

  const wrongKey = await handler(makeReq("/api/config", { key: "wrong-key" }), BASE_ENV);
  assert.equal(wrongKey.status, 401);

  const noServerKey = await handler(makeReq("/api/config"), { ...BASE_ENV, FAMILY_ACCESS_KEY: "" });
  assert.equal(noServerKey.status, 500);
});

test("GET /api/config maps Notion 운영 설정 DB and applies defaults", async () => {
  let capturedHeaders = null;
  const handler = createWorkerHandler(async (url, init) => {
    capturedHeaders = init.headers;
    assert.match(url, /\/databases\/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\/query$/);
    return makeJsonResponse({
      results: [
        {
          id: "cfg-1",
          archived: false,
          in_trash: false,
          properties: {
            "설정 이름": { title: [{ plain_text: "기본 설정" }] },
            "[공통] 앱 제목": { rich_text: [{ plain_text: "생활 비서" }] },
            "[공통] 활성 탭": { multi_select: [{ name: "영어" }, { name: "주식" }] },
            "[공통] 글씨 배율": { number: 1.25 },
            "[영어] TTS 배속": { number: 0.8 },
            "[영어] 하루 문항 수": { number: 6 },
            "[농사] 지역": { rich_text: [{ plain_text: "예시 지역" }] },
            "[주식] 관심 종목": { rich_text: [{ plain_text: "예시 종목" }] },
          },
        },
      ],
    });
  });

  const res = await handler(makeReq("/api/config"), BASE_ENV);
  assert.equal(res.status, 200);
  assert.equal(capturedHeaders["Notion-Version"], "2022-06-28");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.headers.get("Pragma"), null);

  const data = await res.json();
  assert.deepEqual(data.config, {
    configName: "기본 설정",
    appTitle: "생활 비서",
    activeTabs: ["영어", "주식"],
    fontScale: 1.25,
    ttsRate: 0.8,
    dailyLimit: 6,
    farmRegion: "예시 지역",
    stockWatchlist: "예시 종목",
  });
});

test("GET /api/english/items handles Notion cursor pagination and filters blank/archived rows", async () => {
  let callCount = 0;
  const handler = createWorkerHandler(async (_url, init) => {
    callCount += 1;
    const reqBody = JSON.parse(init.body);
    if (callCount === 1) {
      assert.equal(reqBody.start_cursor, undefined);
      return makeJsonResponse({
        results: [
          makeNotionEnglishPage({ id: PAGE_ID_1, term: "First" }),
          makeNotionEnglishPage({ id: "archived-1", term: "Old", archived: true }),
        ],
        has_more: true,
        next_cursor: "cursor-page-2",
      });
    }
    assert.equal(reqBody.start_cursor, "cursor-page-2");
    return makeJsonResponse({
      results: [
        makeNotionEnglishPage({ id: PAGE_ID_2, term: "Second" }),
        makeNotionEnglishPage({ id: "empty-row", term: "", meaning: "", example: "" }),
      ],
      has_more: false,
      next_cursor: null,
    });
  });

  const res = await handler(makeReq("/api/english/items"), BASE_ENV);
  assert.equal(res.status, 200);
  assert.equal(callCount, 2);
  const data = await res.json();
  assert.equal(data.items.length, 2);
  assert.deepEqual(
    data.items.map((i) => i.term),
    ["First", "Second"]
  );
});

test("POST /api/english/analyze calls Gemini Interactions API with fallback and normalizes unit", async () => {
  const calls = [];
  const handler = createWorkerHandler(async (url, init) => {
    const parsedBody = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body: parsedBody });
    if (calls.length === 1) {
      return makeJsonResponse({ error: { message: "overloaded" } }, 503);
    }
    return makeJsonResponse({
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                items: [
                  {
                    term: "I'm on my way.",
                    meaning: "지금 가고 있어요.",
                    nuance: "출발해서 이동 중일 때 써요.",
                    example: "Wait for me, I'm on my way.",
                    exampleKo: "기다려 주세요, 지금 가는 중이에요.",
                    unit: "없는단원",
                    source: "캡처",
                  },
                ],
              }),
            },
          ],
        },
      ],
    });
  });

  const res = await handler(
    makeReq("/api/english/analyze", {
      method: "POST",
      body: {
        text: "화면 캡처 텍스트",
        imageBase64: "data:image/jpeg;base64,ZmFrZUJhc2U2NA==",
      },
    }),
    BASE_ENV
  );

  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1/interactions");
  assert.equal(calls[0].headers["Api-Revision"], "2026-05-20");
  assert.equal(calls[0].headers["x-goog-api-key"], BASE_ENV.LLM_API_KEY);
  assert.equal(calls[0].body.model, "gemini-4-hydrogen");
  assert.equal(calls[0].body.store, false);
  assert.equal(calls[0].body.generation_config.thinking_level, "low");
  assert.equal(calls[0].body.response_format.mime_type, "application/json");
  assert.equal(calls[0].body.input[1].type, "image");
  assert.equal(calls[0].body.input[1].mime_type, "image/jpeg");
  assert.equal(calls[1].body.model, "gemini-3.5-flash-lite");

  const data = await res.json();
  assert.equal(data.modelUsed, "gemini-3.5-flash-lite");
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].unit, "캡처 분석");
});

test("POST /api/english/items prevents duplicates in batch and against existing Notion rows", async () => {
  const createdPayloads = [];
  const handler = createWorkerHandler(async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith("/query")) {
      const targetTerm = body.filter.title.equals;
      if (targetTerm === "Already saved") {
        return makeJsonResponse({
          results: [makeNotionEnglishPage({ id: PAGE_ID_1, term: "Already saved", meaning: "이미 저장됨" })],
        });
      }
      return makeJsonResponse({ results: [] });
    }
    if (url.endsWith("/pages")) {
      createdPayloads.push(body);
      return makeJsonResponse(
        makeNotionEnglishPage({
          id: PAGE_ID_2,
          term: body.properties["표현 / 개념"].title[0].text.content,
          meaning: body.properties["핵심 뜻"].rich_text[0].text.content,
          unit: body.properties["단원"].select.name,
        })
      );
    }
    throw new Error(`Unexpected call: ${url}`);
  });

  const res = await handler(
    makeReq("/api/english/items", {
      method: "POST",
      body: {
        items: [
          { term: "Already saved", meaning: "이미 저장됨", unit: "캡처 분석" },
          { term: "New phrase", meaning: "새 표현", unit: "미허용태그" },
          { term: "new phrase", meaning: "중복 배치", unit: "일상 표현" },
        ],
      },
    }),
    BASE_ENV
  );

  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.createdCount, 1);
  assert.equal(data.deduplicatedCount, 1);
  assert.equal(createdPayloads.length, 1);
  assert.equal(createdPayloads[0].properties["단원"].select.name, "직접 추가");
  assert.equal(createdPayloads[0].properties["숙련도"].rich_text[0].text.content, "새 표현");
  assert.equal(createdPayloads[0].properties["복습 횟수"].number, 0);
});

test("PATCH /api/english/items/:id enforces DB ownership, KST same-day idempotency, and mastery updates", async () => {
  let patchCount = 0;
  let storedCount = 0;
  let storedLastDate = null;

  const handler = createWorkerHandler(async (url, init) => {
    if (init.method === "GET") {
      if (url.endsWith(PAGE_ID_2)) {
        return makeJsonResponse(
          makeNotionEnglishPage({
            id: PAGE_ID_2,
            dbId: "99999999-9999-9999-9999-999999999999",
          })
        );
      }
      return makeJsonResponse(
        makeNotionEnglishPage({
          id: PAGE_ID_1,
          reviewCount: storedCount,
          lastReviewedAt: storedLastDate,
        })
      );
    }
    if (init.method === "PATCH") {
      patchCount += 1;
      const body = JSON.parse(init.body);
      assert.deepEqual(Object.keys(body.properties).sort(), ["마지막 복습일", "복습 횟수", "숙련도"]);
      storedCount = body.properties["복습 횟수"].number;
      storedLastDate = body.properties["마지막 복습일"].date.start;
      return makeJsonResponse({ id: PAGE_ID_1 });
    }
    throw new Error(`Unexpected ${init.method} ${url}`);
  });

  // Cross-DB forbidden check
  const forbidden = await handler(
    makeReq(`/api/english/items/${PAGE_ID_2}`, {
      method: "PATCH",
      body: { outcome: "know", reviewedDate: "2026-12-07" },
    }),
    BASE_ENV
  );
  assert.equal(forbidden.status, 403);

  // Extra field rejection
  const badField = await handler(
    makeReq(`/api/english/items/${PAGE_ID_1}`, {
      method: "PATCH",
      body: { outcome: "know", term: "hack" },
    }),
    BASE_ENV
  );
  assert.equal(badField.status, 400);

  // "again" does not increment count or call PATCH
  const againRes = await handler(
    makeReq(`/api/english/items/${PAGE_ID_1}`, {
      method: "PATCH",
      body: { outcome: "again", reviewedDate: "2026-12-07" },
    }),
    BASE_ENV
  );
  assert.equal(againRes.status, 200);
  const againData = await againRes.json();
  assert.equal(againData.reviewCount, 0);
  assert.equal(patchCount, 0);

  // First "know" today increments count 0 -> 1
  const firstKnow = await handler(
    makeReq(`/api/english/items/${PAGE_ID_1}`, {
      method: "PATCH",
      body: { outcome: "know", reviewedDate: "2026-12-07" },
    }),
    BASE_ENV
  );
  assert.equal(firstKnow.status, 200);
  const firstData = await firstKnow.json();
  assert.equal(firstData.alreadyReviewedToday, false);
  assert.equal(firstData.reviewCount, 1);
  assert.equal(firstData.mastery, "복습 중 (1/5)");
  assert.equal(patchCount, 1);

  // Same-day double-tap "know" is idempotent and skips PATCH
  const secondKnow = await handler(
    makeReq(`/api/english/items/${PAGE_ID_1}`, {
      method: "PATCH",
      body: { outcome: "know", reviewedDate: "2026-12-07" },
    }),
    BASE_ENV
  );
  assert.equal(secondKnow.status, 200);
  const secondData = await secondKnow.json();
  assert.equal(secondData.alreadyReviewedToday, true);
  assert.equal(secondData.reviewCount, 1);
  assert.equal(patchCount, 1);

  // Reaching 5 sets mastery to "익힘 완료"
  storedCount = 4;
  storedLastDate = "2026-12-06";
  const fifthKnow = await handler(
    makeReq(`/api/english/items/${PAGE_ID_1}`, {
      method: "PATCH",
      body: { outcome: "know", reviewedDate: "2026-12-07" },
    }),
    BASE_ENV
  );
  assert.equal(fifthKnow.status, 200);
  const fifthData = await fifthKnow.json();
  assert.equal(fifthData.reviewCount, 5);
  assert.equal(fifthData.mastery, "익힘 완료");
});

test("Upstream errors never leak tokens or DB IDs, and KST date respects Asia/Seoul offset", async () => {
  const handler = createWorkerHandler(async () => makeJsonResponse({ message: BASE_ENV.NOTION_TOKEN }, 500));
  const res = await handler(makeReq("/api/english/items"), BASE_ENV);
  assert.equal(res.status, 502);
  const raw = await res.text();
  assert.doesNotMatch(raw, new RegExp(BASE_ENV.NOTION_TOKEN));
  assert.doesNotMatch(raw, new RegExp(BASE_ENV.NOTION_ENGLISH_DB_ID));
  assert.equal(JSON.parse(raw).error, "Upstream service unavailable");

  // 2026-12-07 15:30 UTC == 2026-12-08 00:30 KST
  assert.equal(getKstDateString(new Date("2026-12-07T15:30:00.000Z")), "2026-12-08");
});
