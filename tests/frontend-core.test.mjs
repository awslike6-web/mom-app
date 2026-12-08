import test from "node:test";
import assert from "node:assert/strict";

import {
  answerSession,
  applyLocalKnow,
  buildTodayDeck,
  createSession,
  currentId,
  evaluateItem,
  formatMasteryLabel,
  getKstDateString,
  isSessionDone,
} from "../js/srs.js";
import {
  buildCleanHash,
  buildExternalOpenUrl,
  detectInAppBrowser,
  normalizeApiBase,
  parseHashParts,
  parseOnboardingLink,
  resolveApiBase,
  resolveOnboarding,
} from "../js/onboarding.js";
import { buildHash, parseRoute, resolveEnabledTabs } from "../js/router.js";
import { computeTargetSize, splitDataUrl } from "../js/image.js";
import { createActionLock, escapeHtml } from "../js/ui.js";
import { computeFontScale, getHomeScreenGuide } from "../js/settings.js";
import { renderWordHighlightHtml, tokenizeWords } from "../js/tts.js";

test("srs: KST date, evaluation, daily deck capping, session requeue, and idempotency", () => {
  // 2026-12-07T15:30:00Z == 2026-12-08 KST
  assert.equal(getKstDateString(new Date("2026-12-07T15:30:00.000Z")), "2026-12-08");
  assert.equal(formatMasteryLabel(0), "새 표현");
  assert.equal(formatMasteryLabel(2), "복습 중 (2/5)");
  assert.equal(formatMasteryLabel(5), "익힘 완료");

  const today = "2026-12-08";
  assert.equal(evaluateItem({ reviewCount: 0, lastReviewedAt: "" }, today).status, "new");
  assert.equal(evaluateItem({ reviewCount: 1, lastReviewedAt: today }, today).status, "doneToday");
  assert.equal(evaluateItem({ reviewCount: 1, lastReviewedAt: "2026-12-07" }, today).status, "due");
  assert.equal(evaluateItem({ reviewCount: 2, lastReviewedAt: "2026-12-07" }, today).status, "upcoming");

  const items = [
    { id: "done-1", term: "Done", reviewCount: 1, lastReviewedAt: today },
    { id: "new-1", term: "New1", reviewCount: 0, lastReviewedAt: "", createdTime: "2026-12-01T00:00:00Z" },
    { id: "due-low", term: "DueLow", reviewCount: 1, lastReviewedAt: "2026-12-05" },
    { id: "due-high", term: "DueHigh", reviewCount: 1, lastReviewedAt: "2026-12-01" },
    { id: "new-2", term: "New2", reviewCount: 0, lastReviewedAt: "", createdTime: "2026-12-02T00:00:00Z" },
  ];

  const meta = buildTodayDeck(items, today, 3);
  assert.equal(meta.doneTodayCount, 1);
  assert.equal(meta.dueCount, 2);
  assert.equal(meta.newCount, 1);
  assert.deepEqual(
    meta.deck.map((i) => i.id),
    ["due-high", "due-low", "new-2"]
  );

  // Session requeues "again" once, then drops on second "again"
  let session = createSession([{ id: "a" }, { id: "b" }]);
  assert.equal(currentId(session), "a");
  session = answerSession(session, "a", "again");
  assert.deepEqual(session.queue, ["b", "a"]);
  session = answerSession(session, "b", "know");
  assert.equal(currentId(session), "a");
  session = answerSession(session, "a", "again");
  assert.equal(isSessionDone(session), true);
  assert.equal(session.knownCount, 1);
  assert.equal(session.againCount, 1);

  // applyLocalKnow same-day idempotency
  const first = applyLocalKnow({ id: "x", reviewCount: 0, lastReviewedAt: "" }, today);
  assert.equal(first.alreadyReviewedToday, false);
  assert.equal(first.item.reviewCount, 1);
  assert.equal(first.item.mastery, "복습 중 (1/5)");
  const second = applyLocalKnow(first.item, today);
  assert.equal(second.alreadyReviewedToday, true);
  assert.equal(second.item.reviewCount, 1);
});

test("onboarding: hash parsing, API base validation, paste parsing, in-app detection, and Kakao redirect", () => {
  assert.equal(normalizeApiBase("https://mom-app-api.demo.workers.dev/"), "https://mom-app-api.demo.workers.dev");
  assert.equal(normalizeApiBase("http://localhost:8787"), "http://localhost:8787");
  assert.equal(normalizeApiBase("http://127.0.0.1:8787/"), "http://127.0.0.1:8787");
  assert.equal(normalizeApiBase("http://evil.example.com"), "");
  assert.equal(normalizeApiBase("https://a.workers.dev/path"), "");
  assert.equal(normalizeApiBase("https://a.workers.dev?x=1"), "");
  assert.equal(normalizeApiBase("https://u:p@a.workers.dev"), "");
  assert.equal(normalizeApiBase("javascript:alert(1)"), "");
  assert.equal(normalizeApiBase("ftp://a.example.com"), "");

  assert.equal(resolveApiBase("https://pinned.workers.dev/", "https://stored.workers.dev"), "https://pinned.workers.dev");
  assert.equal(resolveApiBase("", "https://stored.workers.dev/"), "https://stored.workers.dev");
  assert.equal(resolveApiBase("", "http://evil.example.com"), "");

  assert.deepEqual(parseHashParts("#key=abcdEFGH1234"), { route: "", key: "abcdEFGH1234", api: null, invalid: false });
  assert.deepEqual(parseHashParts("#english&key=abcdEFGH1234&api=https%3A%2F%2Fmy.workers.dev"), {
    route: "english",
    key: "abcdEFGH1234",
    api: "https://my.workers.dev",
    invalid: false,
  });
  assert.deepEqual(parseHashParts("#key=abcdEFGH1234&api=https://raw.workers.dev"), {
    route: "",
    key: "abcdEFGH1234",
    api: "https://raw.workers.dev",
    invalid: false,
  });
  assert.deepEqual(parseHashParts("#key=short"), { route: "", key: null, api: null, invalid: true });
  assert.deepEqual(parseHashParts("#api=https://only-api.workers.dev"), {
    route: "",
    key: null,
    api: "https://only-api.workers.dev",
    invalid: true,
  });
  assert.equal(buildCleanHash("#english/list&key=abcdEFGH1234&api=https://a.workers.dev"), "#english/list");
  assert.equal(buildCleanHash("#key=abcdEFGH1234&api=https://a.workers.dev"), "#english");

  assert.deepEqual(
    parseOnboardingLink("엄마 여기 눌러 보세요 https://example.github.io/mom-app/#key=abcdEFGH1234&api=https%3A%2F%2Fa.workers.dev 감사합니다"),
    { key: "abcdEFGH1234", api: "https://a.workers.dev" }
  );
  assert.equal(parseOnboardingLink("https://example.github.io/mom-app/#key=short"), null);
  assert.equal(parseOnboardingLink("아무 글자"), null);

  const kakaoAndroid = "Mozilla/5.0 (Linux; Android 14; SM-S918N; wv) AppleWebKit/537.36 KAKAOTALK 10.5.0";
  const kakaoIos = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) KAKAOTALK/10.5.0";
  const naverUa = "Mozilla/5.0 (Linux; Android 13) NAVER(inapp; search; 1000; 12.0)";
  const instaUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Instagram 310.0";
  const webviewUa = "Mozilla/5.0 (Linux; Android 13; Pixel 7; wv) AppleWebKit/537.36 Chrome/120.0";
  const chromeUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

  assert.deepEqual(detectInAppBrowser(kakaoAndroid), { isInApp: true, app: "kakaotalk", platform: "android" });
  assert.deepEqual(detectInAppBrowser(kakaoIos), { isInApp: true, app: "kakaotalk", platform: "ios" });
  assert.equal(detectInAppBrowser(naverUa).app, "naver");
  assert.equal(detectInAppBrowser(instaUa).app, "instagram");
  assert.equal(detectInAppBrowser(webviewUa).app, "webview");
  assert.equal(detectInAppBrowser(chromeUa).isInApp, false);

  const href = "https://example.github.io/mom-app/#key=abcdEFGH1234&api=https%3A%2F%2Fa.workers.dev";
  const kakaoUrl = buildExternalOpenUrl(href, detectInAppBrowser(kakaoAndroid));
  assert.match(kakaoUrl, /^kakaotalk:\/\/web\/openExternal\?url=/);
  assert.ok(kakaoUrl.includes(encodeURIComponent("#key=abcdEFGH1234&api=")));
  assert.equal(buildExternalOpenUrl(href, detectInAppBrowser(naverUa)), null);

  assert.equal(resolveOnboarding({ hash: "#key=short", userAgent: chromeUa }).action, "invalid-link");
  assert.equal(resolveOnboarding({ hash: "#key=abcdEFGH1234", userAgent: kakaoAndroid }).action, "open-external");
  const storedRes = resolveOnboarding({ hash: "#key=abcdEFGH1234&api=https%3A%2F%2Fa.workers.dev", userAgent: chromeUa });
  assert.equal(storedRes.action, "store-key");
  assert.equal(storedRes.api, "https://a.workers.dev");
  assert.equal(resolveOnboarding({ hash: "", userAgent: chromeUa, storedKey: "abcdEFGH1234" }).action, "ready");
  assert.equal(resolveOnboarding({ hash: "", userAgent: chromeUa, storedKey: "" }).action, "no-key");

  assert.match(getHomeScreenGuide("android"), /Chrome|크롬/);
  assert.match(getHomeScreenGuide("ios"), /Safari|사파리/);
  assert.match(getHomeScreenGuide("other"), /홈 화면에 추가/);
});

test("tts word tokenization and highlight HTML preserve contractions, hyphens, spacing, and punctuation", () => {
  const tokens = tokenizeWords("Let's use Wi-Fi, don't worry!");
  assert.deepEqual(
    tokens.map((t) => t.word),
    ["Let's", "use", "Wi-Fi", "don't", "worry"]
  );

  const html = renderWordHighlightHtml("Let's go, <mom>!", escapeHtml);
  assert.equal(
    html,
    '<span class="tts-word" data-word-idx="0">Let&#39;s</span> <span class="tts-word" data-word-idx="1">go</span>, &lt;<span class="tts-word" data-word-idx="2">mom</span>&gt;!'
  );
  assert.deepEqual(tokenizeWords("..."), []);
});

test("router: resolves active tabs in canonical order and parses sub-routes safely", () => {
  const tabs = resolveEnabledTabs(["농사", "영어"]);
  assert.deepEqual(
    tabs.map((t) => t.key),
    ["영어", "농사"]
  );
  assert.deepEqual(
    resolveEnabledTabs(["없는탭"]).map((t) => t.key),
    ["영어"]
  );

  assert.deepEqual(parseRoute("#english/add&key=abcdEFGH1234", tabs), { tab: "english", sub: "add" });
  assert.deepEqual(parseRoute("#unknown/foo", tabs), { tab: "english", sub: "today" });
  assert.deepEqual(parseRoute("#farming/sub", tabs), { tab: "farming", sub: "" });

  assert.equal(buildHash("english", "today"), "#english");
  assert.equal(buildHash("english", "list"), "#english/list");
  assert.equal(buildHash("stocks"), "#stocks");
});

test("image pure helpers, action lock, escapeHtml, and font scale clamps", async () => {
  assert.deepEqual(computeTargetSize(4000, 3000, 1280), { width: 1280, height: 960 });
  assert.deepEqual(computeTargetSize(800, 600, 1280), { width: 800, height: 600 });
  assert.deepEqual(computeTargetSize(1500, 3000, 1280), { width: 640, height: 1280 });
  assert.deepEqual(splitDataUrl("data:image/jpeg;base64,ABC="), { mimeType: "image/jpeg", base64: "ABC=" });
  assert.equal(splitDataUrl("not-a-data-url"), null);

  assert.equal(escapeHtml(`<script>"'&`), "&lt;script&gt;&quot;&#39;&amp;");
  assert.equal(computeFontScale(1.2, 0), 1.2);
  assert.equal(computeFontScale(1.2, 2), 1.5);
  assert.equal(computeFontScale(1.9, 2), 2.0);
  assert.equal(computeFontScale(0.5, 0), 0.8);

  const lock = createActionLock();
  let calls = 0;
  let release;
  const barrier = new Promise((r) => { release = r; });

  const firstRun = lock.run("save", async () => {
    calls += 1;
    await barrier;
    return "ok";
  });
  const secondRun = await lock.run("save", async () => {
    calls += 1;
    return "dup";
  });
  assert.equal(secondRun.skipped, true);
  assert.equal(lock.isLocked("save"), true);
  release();
  const firstRes = await firstRun;
  assert.equal(firstRes.skipped, false);
  assert.equal(firstRes.value, "ok");
  assert.equal(calls, 1);
  assert.equal(lock.isLocked("save"), false);

  await assert.rejects(
    lock.run("err", async () => {
      throw new Error("boom");
    })
  );
  assert.equal(lock.isLocked("err"), false);
});

test("import smoke: every JS module imports cleanly in Node without browser globals", async () => {
  const modules = [
    "../js/config.js",
    "../js/storage.js",
    "../js/srs.js",
    "../js/onboarding.js",
    "../js/router.js",
    "../js/api.js",
    "../js/data.js",
    "../js/tts.js",
    "../js/image.js",
    "../js/ui.js",
    "../js/settings.js",
    "../js/app.js",
    "../js/modules/english.js",
    "../js/modules/english-list.js",
    "../js/modules/english-add.js",
    "../js/modules/placeholder.js",
  ];
  for (const modPath of modules) {
    const mod = await import(modPath);
    assert.ok(mod);
  }
});
