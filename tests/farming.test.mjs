import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../js/config.js";
import { createWorkerHandler } from "../worker/index.js";
import {
  clearWeatherCache,
  computeKmaBaseDateTime,
  getFarmingWeather,
  latLonToKmaGrid,
} from "../worker/farming_weather.js";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const BASE_ENV = {
  NOTION_TOKEN: "secret_notion_test_token_12345",
  NOTION_CONFIG_DB_ID: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  NOTION_ENGLISH_DB_ID: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
  NOTION_STOCKS_DB_ID: "cccccccc-cccc-cccc-cccc-cccccccccccc",
  NOTION_FARM_CROPS_DB_ID: "dddddddd-dddd-dddd-dddd-dddddddddddd",
  NOTION_FARM_LOGS_DB_ID: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
  KMA_API_KEY: "test_kma_decoding_key_xyz",
  LLM_API_KEY: "secret_gemini_test_key_67890",
  FAMILY_ACCESS_KEY: "mom-family-key-2026",
  ALLOWED_ORIGINS: "https://example-family.github.io",
};

const ALLOWED_ORIGIN = "https://example-family.github.io";
const CROP_ID_1 = "55555555-5555-5555-5555-555555555555";
const CROP_ID_2 = "66666666-6666-6666-6666-666666666666";
const LOG_ID_1 = "77777777-7777-7777-7777-777777777777";
const SAMPLE_PHOTO_KEY = "farming/2026/12/00000000-0000-4000-8000-000000000001.jpg";

function makeReq(pathStr, { method = "GET", origin = ALLOWED_ORIGIN, key = BASE_ENV.FAMILY_ACCESS_KEY, body } = {}) {
  const headers = {};
  if (origin !== null) headers.Origin = origin;
  if (key !== null) headers["X-Family-Key"] = key;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return new Request(`https://mom-app-api.example.workers.dev${pathStr}`, {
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

function makeMemoryBucket() {
  const store = new Map();
  return {
    store,
    async put(key, value, opts = {}) {
      store.set(key, {
        body: value,
        httpMetadata: opts.httpMetadata || {},
      });
    },
    async get(key) {
      return store.get(key) || null;
    },
  };
}

function makeOpenMeteoResponse({ minTemps = [5, 6, 7, 8, 9, 10, 11] } = {}) {
  const dates = [
    "2026-12-08",
    "2026-12-09",
    "2026-12-10",
    "2026-12-11",
    "2026-12-12",
    "2026-12-13",
    "2026-12-14",
  ];
  return makeJsonResponse({
    current: {
      temperature_2m: 9.2,
      relative_humidity_2m: 58,
      weather_code: 1,
      wind_speed_10m: 2.3,
    },
    daily: {
      time: dates,
      weather_code: [1, 3, 61, 0, 2, 0, 3],
      temperature_2m_min: minTemps,
      temperature_2m_max: [12, 11, 10, 13, 14, 15, 13],
      precipitation_sum: [0, 0.4, 8.5, 0, 0, 0, 1.2],
      precipitation_probability_max: [10, 30, 80, 0, 10, 5, 40],
      wind_speed_10m_max: [3.1, 4.0, 5.2, 2.8, 3.0, 2.5, 3.8],
    },
  });
}

function makeKmaResponse({ tmnDay1 = "2.0" } = {}) {
  return makeJsonResponse({
    response: {
      header: { resultCode: "00", resultMsg: "NORMAL_SERVICE" },
      body: {
        items: {
          item: [
            { category: "TMP", fcstDate: "20261208", fcstTime: "1500", fcstValue: "10" },
            { category: "TMN", fcstDate: "20261208", fcstTime: "0600", fcstValue: "4.0" },
            { category: "TMX", fcstDate: "20261208", fcstTime: "1500", fcstValue: "12.0" },
            { category: "SKY", fcstDate: "20261208", fcstTime: "1500", fcstValue: "1" },
            { category: "PTY", fcstDate: "20261208", fcstTime: "1500", fcstValue: "0" },
            { category: "POP", fcstDate: "20261208", fcstTime: "1500", fcstValue: "10" },
            { category: "PCP", fcstDate: "20261208", fcstTime: "1500", fcstValue: "강수없음" },
            { category: "REH", fcstDate: "20261208", fcstTime: "1500", fcstValue: "55" },
            { category: "WSD", fcstDate: "20261208", fcstTime: "1500", fcstValue: "2.4" },
            { category: "TMN", fcstDate: "20261209", fcstTime: "0600", fcstValue: tmnDay1 },
            { category: "TMX", fcstDate: "20261209", fcstTime: "1500", fcstValue: "11.0" },
            { category: "SKY", fcstDate: "20261209", fcstTime: "1500", fcstValue: "3" },
            { category: "PTY", fcstDate: "20261209", fcstTime: "1500", fcstValue: "0" },
            { category: "POP", fcstDate: "20261209", fcstTime: "1500", fcstValue: "20" },
            { category: "TMN", fcstDate: "20261210", fcstTime: "0600", fcstValue: "5.0" },
            { category: "TMX", fcstDate: "20261210", fcstTime: "1500", fcstValue: "10.0" },
            { category: "PTY", fcstDate: "20261210", fcstTime: "1500", fcstValue: "1" },
            { category: "PCP", fcstDate: "20261210", fcstTime: "1500", fcstValue: "5.5mm" },
            { category: "POP", fcstDate: "20261210", fcstTime: "1500", fcstValue: "70" },
          ],
        },
      },
    },
  });
}

test("farming_weather: LCC grid converts Gwanak-gu Office to (59, 125) and handles KST midnight base_time", () => {
  const grid = latLonToKmaGrid(37.47815, 126.95148);
  assert.deepEqual(grid, { nx: 59, ny: 125 });
  assert.equal(latLonToKmaGrid(null, 127), null);

  // 2026-12-08 00:30 KST == 2026-12-07 15:30 UTC -> previous day 2300
  assert.deepEqual(computeKmaBaseDateTime(new Date("2026-12-07T15:30:00.000Z")), {
    baseDate: "20261207",
    baseTime: "2300",
  });
  // 2026-12-08 02:05 KST == 2026-12-07 17:05 UTC -> before 02:10 release -> previous day 2300
  assert.deepEqual(computeKmaBaseDateTime(new Date("2026-12-07T17:05:00.000Z")), {
    baseDate: "20261207",
    baseTime: "2300",
  });
  // 2026-12-08 02:15 KST == 2026-12-07 17:15 UTC -> 0200 same day
  assert.deepEqual(computeKmaBaseDateTime(new Date("2026-12-07T17:15:00.000Z")), {
    baseDate: "20261208",
    baseTime: "0200",
  });
  // Month boundary: 2026-03-01 00:30 KST == 2026-02-28 15:30 UTC -> 20260228 2300
  assert.deepEqual(computeKmaBaseDateTime(new Date("2026-02-28T15:30:00.000Z")), {
    baseDate: "20260228",
    baseTime: "2300",
  });
  // Year boundary: 2026-01-01 01:00 KST == 2025-12-31 16:00 UTC -> 20251231 2300
  assert.deepEqual(computeKmaBaseDateTime(new Date("2025-12-31T16:00:00.000Z")), {
    baseDate: "20251231",
    baseTime: "2300",
  });
});

test("farming_weather: hybrid KMA+Open-Meteo merge, 3h cache, XML fallback, and <=3C frost warning", async () => {
  clearWeatherCache();
  assert.equal(
    await getFarmingWeather(BASE_ENV, { lat: null, lon: 127.0, regionLabel: "예시" }, async () => {
      throw new Error("Should not fetch without coordinates");
    }),
    null
  );

  let fetchCount = 0;
  const now = new Date("2026-12-08T03:00:00.000Z"); // 12:00 KST
  const hybrid = await getFarmingWeather(
    BASE_ENV,
    { lat: 37.47815, lon: 126.95148, regionLabel: "예시 텃밭" },
    async (url) => {
      fetchCount += 1;
      if (url.includes("apis.data.go.kr")) return makeKmaResponse({ tmnDay1: "2.0" });
      return makeOpenMeteoResponse({ minTemps: [5, 4, 6, 8, 9, 10, 11] });
    },
    now
  );

  assert.equal(fetchCount, 2);
  assert.equal(hybrid.provider, "hybrid-kma");
  assert.equal(hybrid.kmaFallback, false);
  assert.equal(hybrid.fromCache, false);
  assert.equal(hybrid.days.length, 7);
  assert.equal(hybrid.days[0].source, "kma");
  assert.equal(hybrid.days[3].source, "open-meteo");
  assert.equal(hybrid.frostWarning.active, true);
  assert.equal(hybrid.frostWarning.minTemp, 2);

  // Cache hit within 3 hours -> 0 extra fetches
  const cached = await getFarmingWeather(
    BASE_ENV,
    { lat: 37.47815, lon: 126.95148, regionLabel: "예시 텃밭" },
    async () => {
      throw new Error("Should hit 3-hour cache");
    },
    now
  );
  assert.equal(cached.fromCache, true);

  // KMA XML error -> immediate Open-Meteo fallback without frost when minTemp >= 4
  clearWeatherCache();
  const fallbackRes = await getFarmingWeather(
    BASE_ENV,
    { lat: 37.5, lon: 127.0, regionLabel: "예시 텃밭" },
    async (url) => {
      if (url.includes("apis.data.go.kr")) {
        return new Response("<OpenAPI_ServiceResponse><errMsg>SERVICE_ERROR</errMsg></OpenAPI_ServiceResponse>", {
          status: 200,
          headers: { "Content-Type": "application/xml" },
        });
      }
      return makeOpenMeteoResponse({ minTemps: [4, 5, 6, 7, 8, 9, 10] });
    },
    now
  );
  assert.equal(fallbackRes.provider, "open-meteo");
  assert.equal(fallbackRes.kmaFallback, true);
  assert.equal(fallbackRes.frostWarning.active, false);
});

test("Worker /api/farming/* enforces X-Family-Key, CORS, and path safety including photo streaming", async () => {
  const handler = createWorkerHandler(async () => makeJsonResponse({ results: [] }));

  const endpoints = [
    ["/api/farming/bootstrap", "GET"],
    ["/api/farming/logs", "POST"],
    [`/api/farming/logs/${LOG_ID_1}`, "DELETE"],
    ["/api/farming/crops", "POST"],
    [`/api/farming/crops/${CROP_ID_1}`, "PATCH"],
    ["/api/farming/photo", "POST"],
    [`/api/farming/photo/${SAMPLE_PHOTO_KEY}`, "GET"],
    ["/api/farming/ai/parse", "POST"],
    ["/api/farming/ai/diagnose", "POST"],
    ["/api/farming/ai/guide", "POST"],
  ];

  for (const [pathStr, method] of endpoints) {
    const missing = await handler(makeReq(pathStr, { method, key: null }), BASE_ENV);
    assert.equal(missing.status, 401, `${method} ${pathStr} without key must return 401`);
    const badOrigin = await handler(makeReq(pathStr, { method, origin: "https://evil.example.com" }), BASE_ENV);
    assert.equal(badOrigin.status, 403, `${method} ${pathStr} bad origin must return 403`);
  }

  const traversalRes = await handler(
    makeReq("/api/farming/photo/..%2F..%2Fsecret.txt"),
    { ...BASE_ENV, FARM_PHOTOS: makeMemoryBucket() }
  );
  assert.equal(traversalRes.status, 400);
});

test("Worker /api/farming/bootstrap & logs work gracefully without R2 binding and auto-generate title", async () => {
  clearWeatherCache();
  let createdLogBody = null;

  const handler = createWorkerHandler(async (url, init) => {
    if (url.includes(`/databases/${BASE_ENV.NOTION_CONFIG_DB_ID.replaceAll("-", "")}/query`)) {
      return makeJsonResponse({
        results: [
          {
            id: "cfg-1",
            archived: false,
            in_trash: false,
            properties: {
              "설정 이름": { title: [{ plain_text: "기본 설정" }] },
              "[농사] 지역": { rich_text: [{ plain_text: "예시 텃밭" }] },
              "[농사] 위도": { number: null },
              "[농사] 경도": { number: null },
            },
          },
        ],
      });
    }
    if (url.includes(`/databases/${BASE_ENV.NOTION_FARM_CROPS_DB_ID.replaceAll("-", "")}/query`)) {
      return makeJsonResponse({
        results: [
          {
            id: CROP_ID_2,
            archived: false,
            in_trash: false,
            properties: {
              "작물명": { title: [{ plain_text: "고추" }] },
              "상태": { select: { name: "완료" } },
            },
          },
          {
            id: CROP_ID_1,
            archived: false,
            in_trash: false,
            properties: {
              "작물명": { title: [{ plain_text: "상추" }] },
              "상태": { select: { name: "재배중" } },
              "심은 날": { date: { start: "2026-10-01" } },
              "구역": { rich_text: [{ plain_text: "아랫줄" }] },
            },
          },
        ],
        has_more: false,
      });
    }
    if (url.includes(`/databases/${BASE_ENV.NOTION_FARM_LOGS_DB_ID.replaceAll("-", "")}/query`)) {
      return makeJsonResponse({
        results: [
          {
            id: LOG_ID_1,
            archived: false,
            in_trash: false,
            created_time: "2026-12-07T02:00:00.000Z",
            properties: {
              "제목": { title: [{ plain_text: "12/07 상추 수확" }] },
              "날짜": { date: { start: "2026-12-07" } },
              "작물": { relation: [{ id: CROP_ID_1 }] },
              "작업": { multi_select: [{ name: "수확" }] },
              "메모": { rich_text: [{ plain_text: "한 바구니 땄어요." }] },
              "사진 경로": { rich_text: [] },
              "AI 진단": { rich_text: [] },
              "가족 한마디": { rich_text: [{ plain_text: "싱싱해 보여요!" }] },
            },
          },
        ],
        has_more: false,
      });
    }
    if (url.endsWith("/pages") && init.method === "POST") {
      createdLogBody = JSON.parse(init.body);
      return makeJsonResponse({
        id: "88888888-8888-8888-8888-888888888888",
        archived: false,
        in_trash: false,
        created_time: "2026-12-08T02:00:00.000Z",
        properties: {
          "제목": { title: [{ plain_text: createdLogBody.properties["제목"].title[0].text.content }] },
          "날짜": { date: { start: createdLogBody.properties["날짜"].date.start } },
          "작물": { relation: createdLogBody.properties["작물"].relation },
          "작업": { multi_select: createdLogBody.properties["작업"].multi_select },
          "메모": { rich_text: [{ plain_text: "물 흠뻑 줌" }] },
          "사진 경로": { rich_text: [] },
          "AI 진단": { rich_text: [] },
          "가족 한마디": { rich_text: [] },
        },
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });

  const bootRes = await handler(makeReq("/api/farming/bootstrap"), BASE_ENV);
  assert.equal(bootRes.status, 200);
  const boot = await bootRes.json();
  assert.equal(boot.capabilities.photoUpload, false);
  assert.equal(boot.weather, null);
  assert.equal(boot.crops[0].name, "상추");
  assert.equal(boot.crops[1].name, "고추");
  assert.equal(boot.logs[0].familyNote, "싱싱해 보여요!");

  const logRes = await handler(
    makeReq("/api/farming/logs", {
      method: "POST",
      body: {
        date: "2026-12-08",
        cropIds: [CROP_ID_1],
        cropNames: ["상추"],
        actions: ["물주기", "수확"],
        memo: "물 흠뻑 줌",
      },
    }),
    BASE_ENV
  );
  assert.equal(logRes.status, 201);
  const created = await logRes.json();
  assert.equal(created.log.title, "12/08 상추 물주기·수확");

  // Photo upload returns 503 cleanly when FARM_PHOTOS binding is absent
  const noR2Photo = await handler(
    makeReq("/api/farming/photo", {
      method: "POST",
      body: { imageBase64: "data:image/jpeg;base64,ZmFrZQ==" },
    }),
    BASE_ENV
  );
  assert.equal(noR2Photo.status, 503);
});

test("Worker R2 photo upload/stream, ownership delete/patch, and AI parse/diagnose/guide endpoints", async () => {
  const bucket = makeMemoryBucket();
  const envWithR2 = { ...BASE_ENV, FARM_PHOTOS: bucket };
  let archivedCalled = false;

  const handler = createWorkerHandler(async (url, init) => {
    if (url.endsWith(`/pages/${LOG_ID_1}`) && init.method === "GET") {
      return makeJsonResponse({
        id: LOG_ID_1,
        archived: false,
        in_trash: false,
        parent: { type: "database_id", database_id: "99999999-9999-9999-9999-999999999999" },
      });
    }
    if (url.endsWith(`/pages/${CROP_ID_1}`) && init.method === "GET") {
      return makeJsonResponse({
        id: CROP_ID_1,
        archived: false,
        in_trash: false,
        parent: { type: "database_id", database_id: BASE_ENV.NOTION_FARM_CROPS_DB_ID },
      });
    }
    if (url.endsWith(`/pages/${CROP_ID_1}`) && init.method === "PATCH") {
      const body = JSON.parse(init.body);
      archivedCalled = Boolean(body.archived);
      return makeJsonResponse({
        id: CROP_ID_1,
        properties: {
          "작물명": { title: [{ plain_text: "상추" }] },
          "상태": { select: { name: body.properties["상태"].select.name } },
        },
      });
    }
    if (url.includes("generativelanguage.googleapis.com/v1/interactions")) {
      const body = JSON.parse(init.body);
      let responseObj;
      if (body.system_instruction.includes("분류해 주세요")) {
        responseObj = {
          cropIds: [CROP_ID_1, "not-in-list"],
          actions: ["물주기", "잘못된작업"],
          cleanedMemo: "상추에 물을 충분히 주었어요.",
        };
      } else if (body.system_instruction.includes("농사 도우미")) {
        responseObj = {
          summary: "아랫잎 끝이 살짝 말라 있어요.",
          cause: "물 마름이나 햇볕 부족일 수 있어요.",
          actions: ["겉흙이 말랐을 때 아침에 물 주기", "누런 아랫잎 떼어 내기"],
        };
      } else {
        responseObj = {
          lines: ["아침 햇빛을 충분히 받게 해 주세요.", "물 빠짐을 살펴 주세요.", "추운 밤엔 덮개를 덮어 주세요."],
        };
      }
      return makeJsonResponse({
        steps: [{ type: "model_output", content: [{ type: "text", text: JSON.stringify(responseObj) }] }],
      });
    }
    throw new Error(`Unexpected fetch: ${init.method} ${url}`);
  });

  // Upload and fetch back from mocked R2
  const upRes = await handler(
    makeReq("/api/farming/photo", {
      method: "POST",
      body: { imageBase64: "data:image/jpeg;base64,ZmFrZUltYWdl" },
    }),
    envWithR2
  );
  assert.equal(upRes.status, 201);
  const { photoKey } = await upRes.json();
  assert.match(photoKey, /^farming\/\d{4}\/\d{2}\/[0-9a-f-]+\.jpg$/);

  const getRes = await handler(makeReq(`/api/farming/photo/${photoKey}`), envWithR2);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("Cache-Control"), "private, max-age=86400");
  assert.equal(getRes.headers.get("Content-Type"), "image/jpeg");

  // Cross-DB delete rejected
  const crossDbDel = await handler(makeReq(`/api/farming/logs/${LOG_ID_1}`, { method: "DELETE" }), envWithR2);
  assert.equal(crossDbDel.status, 403);

  // Crop status patch
  const patchRes = await handler(
    makeReq(`/api/farming/crops/${CROP_ID_1}`, { method: "PATCH", body: { status: "휴식" } }),
    envWithR2
  );
  assert.equal(patchRes.status, 200);
  assert.equal((await patchRes.json()).crop.status, "휴식");
  assert.equal(archivedCalled, false);

  // AI Parse filters out unknown crop IDs and invalid actions
  const parseRes = await handler(
    makeReq("/api/farming/ai/parse", {
      method: "POST",
      body: { text: "상추 물 줬어", crops: [{ id: CROP_ID_1, name: "상추" }] },
    }),
    envWithR2
  );
  assert.equal(parseRes.status, 200);
  const parsed = await parseRes.json();
  assert.deepEqual(parsed.cropIds, [CROP_ID_1]);
  assert.deepEqual(parsed.actions, ["물주기"]);

  // AI Diagnose
  const diagRes = await handler(
    makeReq("/api/farming/ai/diagnose", {
      method: "POST",
      body: { imageBase64: "data:image/jpeg;base64,ZmFrZUltYWdl", cropName: "상추" },
    }),
    envWithR2
  );
  assert.equal(diagRes.status, 200);
  assert.equal((await diagRes.json()).actions.length, 2);

  // AI Guide
  const guideRes = await handler(
    makeReq("/api/farming/ai/guide", {
      method: "POST",
      body: { cropName: "상추", regionLabel: "예시 텃밭", month: 12 },
    }),
    envWithR2
  );
  assert.equal(guideRes.status, 200);
  assert.equal((await guideRes.json()).lines.length, 3);
});

test("frontend farming modules import cleanly, stay under 800 lines, and register farming module", async () => {
  const farmingTab = CONFIG.TABS.find((t) => t.route === "farming");
  assert.equal(farmingTab?.module, "farming");

  const modMain = await import("../js/modules/farming.js");
  const modUi = await import("../js/modules/farming_weather_ui.js");
  assert.equal(typeof modMain.createFarmingModule, "function");
  assert.equal(typeof modUi.renderWeatherSectionHtml, "function");

  const checkedFiles = [
    "worker/farming.js",
    "worker/farming_ai.js",
    "worker/farming_weather.js",
    "js/modules/farming.js",
    "js/modules/farming_weather_ui.js",
    "css/farming.css",
  ];
  for (const rel of checkedFiles) {
    const lines = fs.readFileSync(path.join(ROOT_DIR, rel), "utf8").split(/\r?\n/).length;
    assert.ok(lines < 800, `${rel} must be under 800 lines (got ${lines})`);
  }
});
