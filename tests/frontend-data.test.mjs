import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../js/config.js";
import { ApiError, createApiClient, toFriendlyMessage } from "../js/api.js";
import { createDataService, normalizeConfig } from "../js/data.js";
import { createStore } from "../js/storage.js";
import { createTts, pickEnglishVoice } from "../js/tts.js";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeMemoryStore() {
  const map = new Map();
  return createStore({
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  });
}

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("api client: cache-buster query, X-Family-Key header, no Pragma/cache option, errors & timeout", async () => {
  const seen = [];
  const api = createApiClient({
    baseUrl: "https://worker.example.workers.dev/",
    getKey: () => "family-key-1234",
    now: () => 99999,
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      if (url.includes("/api/config")) return jsonRes({ config: { appTitle: "생활 비서" } });
      if (url.includes("/api/unauth")) return jsonRes({ error: "Unauthorized" }, 401);
      if (url.includes("/api/net")) throw new Error("socket closed");
      return jsonRes({ ok: true });
    },
  });

  const cfg = await api.getConfig();
  assert.equal(cfg.appTitle, "생활 비서");
  assert.equal(seen[0].url, "https://worker.example.workers.dev/api/config?t=99999");
  assert.equal(seen[0].init.headers["X-Family-Key"], "family-key-1234");
  assert.equal(seen[0].init.headers["Content-Type"], undefined);
  assert.equal(seen[0].init.headers.Pragma, undefined);
  assert.equal("cache" in seen[0].init, false);

  await api.saveEnglishItems([{ term: "Hi", meaning: "안녕" }]);
  assert.equal(seen[1].url, "https://worker.example.workers.dev/api/english/items");
  assert.equal(seen[1].init.headers["Content-Type"], "application/json");

  await assert.rejects(api.request("/api/unauth"), (err) => err instanceof ApiError && err.code === "unauthorized");
  await assert.rejects(api.request("/api/net"), (err) => err instanceof ApiError && err.code === "network");

  // Timeout check
  const slowApi = createApiClient({
    baseUrl: "https://worker.example.workers.dev",
    getKey: () => "family-key-1234",
    timeoutMs: 20,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }),
  });
  await assert.rejects(slowApi.getConfig(), (err) => err instanceof ApiError && err.code === "timeout");

  assert.match(toFriendlyMessage(new ApiError(0, "network")), /인터넷/);
  assert.match(toFriendlyMessage(new ApiError(0, "timeout")), /오래/);
  assert.match(toFriendlyMessage(new ApiError(401, "unauthorized")), /링크/);
  assert.match(toFriendlyMessage(new ApiError(400, "bad_request")), /확인/);
  assert.match(toFriendlyMessage(new ApiError(0, "demo")), /직접 입력/);
});

test("data service: normalizeConfig, remote/cache/demo fallback, offline review queue & flush, demo save", async () => {
  const normalized = normalizeConfig({
    appTitle: "  ",
    activeTabs: ["알수없음"],
    fontScale: 9,
    ttsRate: 0.1,
    dailyLimit: 99,
  });
  assert.equal(normalized.appTitle, "생활 비서");
  assert.deepEqual(normalized.activeTabs, ["영어"]);
  assert.equal(normalized.fontScale, 2.0);
  assert.equal(normalized.ttsRate, 0.5);
  assert.equal(normalized.dailyLimit, 20);

  // 1) Demo mode behavior
  const demoStore = makeMemoryStore();
  const demoApi = createApiClient({ baseUrl: "", getKey: () => "" });
  const seed = [
    { id: "seed-1", term: "Hello", meaning: "안녕", reviewCount: 0, lastReviewedAt: "", mastery: "새 표현" },
  ];
  const demoData = createDataService({
    api: demoApi,
    store: demoStore,
    loadSeed: async () => seed,
    now: () => new Date("2026-12-08T02:00:00.000Z"),
  });

  await assert.rejects(demoData.analyze({ text: "Hi" }), (e) => e.code === "demo");
  const saveRes = await demoData.saveItems([
    { term: "hello", meaning: "중복" },
    { term: "Take care", meaning: "잘 지내세요", unit: "없는단원" },
  ]);
  assert.equal(saveRes.createdCount, 1);
  assert.equal(saveRes.deduplicatedCount, 1);
  assert.equal(saveRes.items[1].unit, "직접 추가");

  const loadedDemo = await demoData.loadItems();
  assert.equal(loadedDemo.source, "demo");
  assert.equal(loadedDemo.items.length, 2);

  const firstReview = await demoData.recordReview(loadedDemo.items[0], "know");
  assert.equal(firstReview.alreadyReviewedToday, false);
  assert.equal(firstReview.item.reviewCount, 1);
  const secondReview = await demoData.recordReview(firstReview.item, "know");
  assert.equal(secondReview.alreadyReviewedToday, true);

  // 2) Remote mode + cache + offline queue + flush
  const remoteStore = makeMemoryStore();
  let failRemote = false;
  let patchCalls = 0;
  const remoteApi = createApiClient({
    baseUrl: "https://worker.example.workers.dev",
    getKey: () => "family-key-1234",
    fetchImpl: async (url, init) => {
      if (failRemote) throw new Error("offline");
      if (url.includes("/api/config")) return jsonRes({ config: { appTitle: "우리집 비서", activeTabs: ["영어", "농사"] } });
      if (url.includes("/api/english/items") && init.method === "GET") {
        return jsonRes({
          items: [{ id: "page-1", term: "Good morning", meaning: "좋은 아침", reviewCount: 0, lastReviewedAt: "", mastery: "새 표현" }],
        });
      }
      if (url.includes("/api/english/items/page-1") && init.method === "PATCH") {
        patchCalls += 1;
        return jsonRes({ ok: true, reviewCount: 1, lastReviewedAt: "2026-12-08", mastery: "복습 중 (1/5)" });
      }
      return jsonRes({}, 404);
    },
  });

  const remoteData = createDataService({
    api: remoteApi,
    store: remoteStore,
    loadSeed: async () => seed,
    now: () => new Date("2026-12-08T02:00:00.000Z"),
  });

  const cfgOk = await remoteData.loadConfig();
  assert.equal(cfgOk.source, "remote");
  const itemsOk = await remoteData.loadItems();
  assert.equal(itemsOk.source, "notion");

  failRemote = true;
  const cfgCached = await remoteData.loadConfig();
  assert.equal(cfgCached.source, "cache");
  const itemsCached = await remoteData.loadItems();
  assert.equal(itemsCached.source, "cache");

  // Queued offline review (deduped on repeated know)
  const q1 = await remoteData.recordReview(itemsOk.items[0], "know");
  assert.equal(q1.queued, true);
  await remoteData.recordReview(itemsOk.items[0], "know");
  assert.equal(remoteStore.getJson(CONFIG.STORAGE_KEYS.PENDING_REVIEWS, []).length, 1);

  // "again" does not hit API or queue
  const ag = await remoteData.recordReview(itemsOk.items[0], "again");
  assert.equal(ag.queued, false);
  assert.equal(patchCalls, 0);

  // Back online -> flush
  failRemote = false;
  const flushed = await remoteData.flushPendingReviews();
  assert.deepEqual(flushed, { flushed: 1, remaining: 0 });
  assert.equal(patchCalls, 1);
});

test("tts controller: picks en-US voice first, invokes cancel then speak synchronously, handles unsupported", () => {
  const chosen = pickEnglishVoice([
    { name: "FR", lang: "fr-FR" },
    { name: "UK", lang: "en-GB" },
    { name: "US", lang: "en_US" },
  ]);
  assert.equal(chosen.name, "US");

  const events = [];
  class FakeUtterance {
    constructor(text) {
      this.text = text;
    }
  }
  const tts = createTts({
    getRate: () => 0.85,
    win: {
      SpeechSynthesisUtterance: FakeUtterance,
      speechSynthesis: {
        getVoices: () => [{ name: "US", lang: "en-US" }],
        cancel: () => events.push("cancel"),
        speak: (u) => events.push({ speak: u.text, lang: u.lang, rate: u.rate, voice: u.voice.name }),
      },
    },
  });

  assert.equal(tts.supported, true);
  assert.equal(tts.speak("Hello"), true);
  assert.deepEqual(events, [
    "cancel",
    { speak: "Hello", lang: "en-US", rate: 0.85, voice: "US" },
  ]);

  const noTts = createTts({ win: {} });
  assert.equal(noTts.supported, false);
  assert.equal(noTts.speak("Hello"), false);
});

test("tts word-by-word: queues utterances synchronously and isolates stale callbacks via playbackId", () => {
  const queued = [];
  let cancels = 0;
  class FakeUtterance {
    constructor(text) {
      this.text = text;
    }
  }
  const tts = createTts({
    getRate: () => 0.75,
    win: {
      SpeechSynthesisUtterance: FakeUtterance,
      speechSynthesis: {
        getVoices: () => [{ name: "US", lang: "en-US" }],
        cancel: () => { cancels += 1; },
        speak: (u) => { queued.push(u); },
      },
    },
  });

  const startedA = [];
  let doneA = 0;
  let stoppedA = 0;
  assert.equal(
    tts.speakWordByWord("Let's go home!", {
      onWordStart: (idx, tok) => startedA.push(`${idx}:${tok.word}`),
      onDone: () => { doneA += 1; },
      onStop: () => { stoppedA += 1; },
    }),
    true
  );

  assert.equal(cancels, 1);
  assert.equal(tts.isWordByWordPlaying(), true);
  assert.deepEqual(queued.map((u) => u.text), ["Let's", "go", "home"]);
  assert.equal(queued[0].rate, 0.75);

  queued[0].onstart();
  queued[1].onstart();
  assert.deepEqual(startedA, ["0:Let's", "1:go"]);

  // Stop interrupts session A cleanly
  const staleUtter = queued[2];
  tts.stop();
  assert.equal(tts.isWordByWordPlaying(), false);
  assert.equal(stoppedA, 1);

  // Start session B and fire stale callbacks from session A -> must be ignored
  const startedB = [];
  let doneB = 0;
  tts.speakWordByWord("Take care.", {
    onWordStart: (idx) => startedB.push(idx),
    onDone: () => { doneB += 1; },
  });

  staleUtter.onstart();
  staleUtter.onend();
  assert.equal(doneA, 0);
  assert.deepEqual(startedB, []);
  assert.equal(tts.isWordByWordPlaying(), true);

  // Session B completes normally
  const bFirst = queued[3];
  const bLast = queued[4];
  bFirst.onstart();
  bLast.onstart();
  bLast.onend();
  assert.deepEqual(startedB, [0, 1]);
  assert.equal(doneB, 1);
  assert.equal(tts.isWordByWordPlaying(), false);
});

test("template hygiene: no personal/region strings, no forbidden browser tokens, API_BASE_URL is empty", () => {
  const forbiddenPersonal = new RegExp(
    ["\\uCC3D\\uC6D0", "aws" + "like6", "\\uC0BC\\uC131\\uC804\\uC790", "42fa" + "2711", "@gmail\\.com"].join("|")
  );
  const forbiddenJsTokens = new RegExp(
    ["Prag" + "ma", "toISOString\\(\\)\\.sli" + "ce", "user-scal" + "able"].join("|")
  );

  function collectFiles(dirRel) {
    const abs = path.join(ROOT_DIR, dirRel);
    if (!fs.existsSync(abs)) return [];
    const out = [];
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const rel = path.join(dirRel, entry.name);
      if (entry.isDirectory()) out.push(...collectFiles(rel));
      else out.push(rel);
    }
    return out;
  }

  const allChecked = [
    "index.html",
    "manifest.webmanifest",
    "icons/icon.svg",
    "seed.json",
    "README.md",
    "DEPLOY.md",
    "worker/wrangler.toml",
    "worker/.dev.vars.example",
    ...collectFiles("css"),
    ...collectFiles("js"),
    ...collectFiles("tools").filter((f) => f.endsWith(".mjs")),
    ...collectFiles("worker").filter((f) => f.endsWith(".js")),
    ...collectFiles("tests").filter((f) => f.endsWith(".mjs")),
  ];

  for (const rel of allChecked) {
    const content = fs.readFileSync(path.join(ROOT_DIR, rel), "utf8");
    assert.equal(forbiddenPersonal.test(content), false, `Personal/region token found in ${rel}`);
    if (rel.startsWith("js" + path.sep)) {
      assert.equal(forbiddenJsTokens.test(content), false, `Forbidden JS token found in ${rel}`);
    }
  }

  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
  assert.equal(/user-scalable|maximum-scale/i.test(indexHtml), false);
  assert.equal(CONFIG.API_BASE_URL, "");
});
