import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outArgIdx = process.argv.indexOf("--out");
const OUT_DIR = path.resolve(ROOT_DIR, outArgIdx !== -1 && process.argv[outArgIdx + 1] ? process.argv[outArgIdx + 1] : ".mobile-check");

const STATIC_URL = "http://127.0.0.1:4173";
const MOCK_API_URL = "http://127.0.0.1:8787";
const DEFAULT_UA = "Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const KAKAO_UA = "Mozilla/5.0 (Linux; Android 14; SM-S918N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 KAKAOTALK 10.8.0";

const LINK_LOCAL = "#key=local-dev-key-1234&api=http%3A%2F%2F127.0.0.1%3A8787";
const ACK = { "mom-app:demo-ack:v1": "1" };
const REMOTE = { "mom-app:family-key:v1": "local-dev-key-1234", "mom-app:api-base:v1": MOCK_API_URL };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("Headless Chrome/Edge binary not found");
}

async function isPortOpen(url) {
  try {
    const res = await fetch(url);
    return res.status > 0;
  } catch {
    return false;
  }
}

async function waitForServer(url, child, label) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${label} exited early with code ${child.exitCode}`);
    if (await isPortOpen(url)) return;
    await sleep(120);
  }
  throw new Error(`${label} did not respond on ${url}`);
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const listeners = [];

    ws.addEventListener("open", () => {
      resolve({
        send(method, params = {}, sessionId = undefined) {
          const id = nextId++;
          const payload = { id, method, params };
          if (sessionId) payload.sessionId = sessionId;
          return new Promise((res, rej) => {
            pending.set(id, { res, rej });
            ws.send(JSON.stringify(payload));
          });
        },
        onEvent(fn) {
          listeners.push(fn);
        },
        close() {
          try { ws.close(); } catch { /* ignore */ }
        },
      });
    });

    ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(`${msg.error.code}: ${msg.error.message}`));
        else res(msg.result);
      } else if (msg.method) {
        for (const fn of listeners) fn(msg);
      }
    });

    ws.addEventListener("error", (err) => reject(err.error || new Error("WebSocket error")));
  });
}

async function launchChrome(chromePath, extraFlag = "") {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mom-app-chrome-"));
  const args = [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--hide-scrollbars",
    ...(extraFlag ? [extraFlag] : []),
    "about:blank",
  ];
  const proc = spawn(chromePath, args, { stdio: "ignore" });

  const portFile = path.join(userDataDir, "DevToolsActivePort");
  const deadline = Date.now() + 10000;
  let debugPort = null;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`Chrome exited with code ${proc.exitCode}`);
    if (fs.existsSync(portFile)) {
      const lines = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/);
      const parsed = Number.parseInt(lines[0], 10);
      if (parsed > 0) {
        debugPort = parsed;
        break;
      }
    }
    await sleep(100);
  }
  if (!debugPort) throw new Error("Timed out waiting for DevToolsActivePort");

  const verRes = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
  const verJson = await verRes.json();
  return { proc, userDataDir, debugPort, wsUrl: verJson.webSocketDebuggerUrl };
}

async function connectChrome(chromePath) {
  let instance = await launchChrome(chromePath);
  try {
    const client = await createCdpClient(instance.wsUrl);
    return { ...instance, client };
  } catch {
    try { instance.proc.kill(); } catch { /* ignore */ }
    fs.rmSync(instance.userDataDir, { recursive: true, force: true });
    instance = await launchChrome(chromePath, "--remote-allow-origins=*");
    const client = await createCdpClient(instance.wsUrl);
    return { ...instance, client };
  }
}

const METRICS_EXPR = `(() => {
  const vw = document.documentElement.clientWidth;
  const scrollW = document.documentElement.scrollWidth;
  const isVisible = (el) => {
    if (!el || el.closest("[hidden]")) return false;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const offenders = [];
  for (const el of document.querySelectorAll("body *")) {
    if (!isVisible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 || r.left < -1) {
      offenders.push(el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\\s+/).join(".") : ""));
      if (offenders.length >= 10) break;
    }
  }
  const smallTargets = [];
  for (const el of document.querySelectorAll("button, a[href], input:not([type=checkbox]):not([type=file]), textarea, .candidate-check")) {
    if (!isVisible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.height < 44 || r.width < 44) {
      smallTargets.push({ tag: el.tagName.toLowerCase(), id: el.id || "", text: (el.textContent || "").trim().slice(0, 24), w: Math.round(r.width), h: Math.round(r.height) });
    }
  }
  const storage = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith("mom-app:")) storage[k] = localStorage.getItem(k);
  }
  const overlayEl = document.querySelector("#overlayRoot .overlay");
  const badgeEl = document.getElementById("modeBadge");
  return {
    vw,
    scrollW,
    overflowX: scrollW > vw + 1,
    offenders,
    smallTargets,
    hash: location.hash,
    storage,
    badgeText: badgeEl ? badgeEl.textContent : "",
    badgeHidden: badgeEl ? badgeEl.hidden : true,
    overlayId: overlayEl ? overlayEl.id : "",
    fontScale: getComputedStyle(document.documentElement).getPropertyValue("--font-scale").trim(),
    bottomTabCount: document.querySelectorAll("#bottomTabs .bottom-tab").length,
    stageText: (document.getElementById("appStage")?.textContent || "").trim(),
    hasBriefingCard: Boolean(document.getElementById("stockBriefingCard")),
    hasExplainResult: Boolean(document.getElementById("explainResultBox")),
    hasRiskBox: Boolean(document.querySelector(".risk-box")),
    stockCardCount: document.querySelectorAll(".stock-card").length,
    cspViolations: Array.isArray(window.__cspViolations) ? window.__cspViolations.slice() : [],
    hasConnectInput: Boolean(document.getElementById("connectLinkInput")),
    hasKnowBtn: Boolean(document.getElementById("knowBtn")),
    hasAgainBtn: Boolean(document.getElementById("againBtn")),
    visibleDetailsCount: Array.from(document.querySelectorAll(".list-details")).filter((d) => !d.hidden).length,
    hasManualBox: Boolean(document.getElementById("manualFormBox")),
    candidateCount: document.querySelectorAll(".candidate").length,
    hasFarmWeather: Boolean(document.getElementById("farmWeatherCard")),
    hasFarmForecastList: Boolean(document.getElementById("farmForecastList")),
    farmLogCount: document.querySelectorAll(".farm-log-card").length,
    farmBlobImgCount: Array.from(document.querySelectorAll(".farm-photo-img")).filter((img) => String(img.src || "").startsWith("blob:")).length,
    farmFamilyNoteCount: document.querySelectorAll(".farm-family-note").length,
  };
})()`;

const SCENARIOS = [
  { name: "first-visit", widths: [360, 390], url: `${STATIC_URL}/`, preload: null, actions: [], check: (m) => m.overlayId === "connectOverlay" && m.hasConnectInput },
  { name: "demo-today", widths: [360, 390], url: `${STATIC_URL}/`, preload: ACK, actions: [], checkManifest: true, check: (m) => m.badgeText === "체험 모드" && !m.badgeHidden && !m.overlayId },
  { name: "demo-reveal", widths: [360, 390], url: `${STATIC_URL}/`, preload: ACK, actions: [{ js: `document.getElementById("revealBtn")?.click()`, waitMs: 500 }], check: (m) => m.hasKnowBtn && m.hasAgainBtn },
  { name: "demo-list", widths: [360, 390], url: `${STATIC_URL}/#english/list`, preload: ACK, actions: [{ js: `document.querySelector(".list-card-toggle")?.click()`, waitMs: 400 }], check: (m) => m.visibleDetailsCount >= 1 },
  { name: "demo-add-manual", widths: [360, 390], url: `${STATIC_URL}/#english/add`, preload: ACK, actions: [{ js: `document.getElementById("toggleManualBtn")?.click()`, waitMs: 400 }], check: (m) => m.hasManualBox },
  { name: "demo-settings", widths: [360, 390], url: `${STATIC_URL}/`, preload: ACK, actions: [{ js: `document.getElementById("settingsBtn")?.click()`, waitMs: 400 }], check: (m) => m.overlayId === "settingsOverlay" },
  { name: "demo-font-max", widths: [360, 390], url: `${STATIC_URL}/`, preload: { ...ACK, "mom-app:config-cache:v1": JSON.stringify({ fontScale: 1.7 }), "mom-app:font-step:v1": "2" }, actions: [{ js: `document.getElementById("revealBtn")?.click()`, waitMs: 400 }], check: (m) => m.fontScale === "2" },
  { name: "remote-onboarding", widths: [360, 390], url: `${STATIC_URL}/${LINK_LOCAL}`, preload: null, actions: [], check: (m) => m.hash === "#english" && Boolean(m.storage["mom-app:family-key:v1"]) && m.storage["mom-app:api-base:v1"] === MOCK_API_URL && m.badgeHidden && m.bottomTabCount === 3 },
  { name: "remote-add-review", widths: [360, 390], url: `${STATIC_URL}/#english/add`, preload: REMOTE, actions: [{ js: `(() => { const ta = document.getElementById("pasteTextInput"); ta.value = "I'm on my way. Take your time."; ta.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("analyzeBtn")?.click(); })()`, waitMs: 1500 }], check: (m) => m.candidateCount >= 1 },
  { name: "remote-stocks", widths: [360, 390], url: `${STATIC_URL}/#stocks`, preload: REMOTE, actions: [{ js: "void 0", waitMs: 500 }], check: (m) => m.stockCardCount >= 2 },
  { name: "stocks-main", widths: [375], url: `${STATIC_URL}/#stocks`, preload: REMOTE, actions: [{ js: "void 0", waitMs: 500 }], check: (m) => m.stockCardCount >= 2 && m.stageText.includes("한빛전자") },
  {
    name: "stocks-search-check",
    widths: [375],
    url: `${STATIC_URL}/#stocks`,
    preload: REMOTE,
    actions: [
      { js: `document.getElementById("openStockSearchBtn")?.click()`, waitMs: 300 },
      { js: `(() => { const inp = document.getElementById("stockSearchInput"); inp.value = "000999"; inp.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("stockSearchSubmitBtn")?.click(); })()`, waitMs: 600 },
      { js: `document.querySelector("[data-cand-idx='0']")?.click()`, waitMs: 600 },
    ],
    check: (m) => m.overlayId === "stockSearchOverlay" && m.hasRiskBox,
  },
  {
    name: "stocks-detail",
    widths: [375],
    url: `${STATIC_URL}/#stocks`,
    preload: REMOTE,
    actions: [{ js: `document.querySelector(".stock-card")?.click()`, waitMs: 700 }],
    check: (m) => m.hasBriefingCard && m.hasRiskBox && m.stageText.includes("3줄 쉬운 브리핑"),
  },
  {
    name: "stocks-explain",
    widths: [375],
    url: `${STATIC_URL}/#stocks`,
    preload: REMOTE,
    actions: [
      { js: `document.getElementById("openStockExplainBtn")?.click()`, waitMs: 300 },
      { js: `(() => { const ta = document.getElementById("stockExplainTextInput"); ta.value = "유상증자가 무슨 뜻인가요?"; ta.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("runExplainBtn")?.click(); })()`, waitMs: 800 },
    ],
    check: (m) => m.overlayId === "stockExplainOverlay" && m.hasExplainResult,
  },
  {
    name: "stocks-font-12",
    widths: [375],
    url: `${STATIC_URL}/#stocks`,
    preload: { ...REMOTE, "mom-app:config-cache:v1": JSON.stringify({ activeTabs: ["영어", "주식", "농사"], fontScale: 1.2 }), "mom-app:font-step:v1": "0" },
    actions: [{ js: "void 0", waitMs: 500 }],
    check: (m) => m.fontScale === "1.2" && m.stockCardCount >= 2,
  },
  { name: "paste-link", widths: [360, 390], url: `${STATIC_URL}/`, preload: null, actions: [{ js: `(() => { const inp = document.getElementById("connectLinkInput"); inp.value = "${STATIC_URL}/${LINK_LOCAL}"; document.getElementById("connectLinkBtn")?.click(); })()`, waitMs: 2500 }], check: (m) => m.hash === "#english" && Boolean(m.storage["mom-app:family-key:v1"]) && Boolean(m.storage["mom-app:api-base:v1"]) && !m.overlayId },
  { name: "kakao-inapp", widths: [360, 390], url: `${STATIC_URL}/${LINK_LOCAL}`, preload: null, ua: KAKAO_UA, ignoreKakaoErr: true, actions: [], check: (m) => m.overlayId === "inAppOverlay" && !m.storage["mom-app:family-key:v1"] && m.hash.includes("key=") },
  { name: "invalid-link", widths: [360, 390], url: `${STATIC_URL}/#key=local-dev-key-1234&api=http%3A%2F%2Fevil.example.com`, preload: null, actions: [], check: (m) => m.overlayId === "invalidLinkOverlay" && !m.storage["mom-app:family-key:v1"] && !m.hash.includes("key=") },
  { name: "csp-workers-dev", widths: [360], url: `${STATIC_URL}/#key=local-dev-key-1234&api=https%3A%2F%2Fmom-app-api.csp-check.workers.dev`, preload: null, cspOnly: true, actions: [{ js: "void 0", waitMs: 2500 }], check: (m) => m.cspViolations.length === 0 },
  {
    name: "farming-main",
    widths: [360, 390],
    url: `${STATIC_URL}/#farming`,
    preload: REMOTE,
    actions: [
      { js: `document.getElementById("farmWeatherToggleBtn")?.click()`, waitMs: 300 },
      { js: `document.querySelector(".farm-photo-slot")?.scrollIntoView()`, waitMs: 700 },
    ],
    check: (m) =>
      m.hasFarmWeather &&
      m.hasFarmForecastList &&
      m.farmLogCount >= 2 &&
      m.farmBlobImgCount >= 1 &&
      m.farmFamilyNoteCount >= 1,
  },
  {
    name: "farming-flow",
    widths: [360],
    url: `${STATIC_URL}/#farming`,
    preload: REMOTE,
    actions: [
      {
        js: `(() => { const ta = document.getElementById("farmMemoInput"); ta.value = "오늘 토마토에 물 주고 순 쳐 줬어"; ta.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("farmAiParseBtn")?.click(); })()`,
        waitMs: 500,
      },
      { js: `document.getElementById("saveFarmLogBtn")?.click()`, waitMs: 600 },
    ],
    check: (m) => m.farmLogCount >= 3 && m.stageText.includes("오늘 토마토에 물 주고 순 쳐 줬어"),
  },
  {
    name: "farming-font-13",
    widths: [360],
    url: `${STATIC_URL}/#farming`,
    preload: {
      ...REMOTE,
      "mom-app:font-step:v1": "1",
    },
    actions: [{ js: "void 0", waitMs: 500 }],
    check: (m) => Number.parseFloat(m.fontScale) >= 1.3 && m.hasFarmWeather && m.farmLogCount >= 2,
  },
  { name: "csp-control", widths: [360], url: `${STATIC_URL}/`, preload: ACK, cspControl: true, actions: [{ js: `fetch("https://example.com/csp-probe").catch(() => {})`, waitMs: 1000 }], check: (m) => m.cspViolations.length >= 1 },
];

async function runScenario(client, sc, width) {
  const { browserContextId } = await client.send("Target.createBrowserContext");
  const errors = [];
  const cspErrors = [];

  try {
    const { targetId } = await client.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await client.send("Target.attachToTarget", { targetId, flatten: true });

    client.onEvent((msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === "Runtime.exceptionThrown") {
        const text = msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || "Exception";
        errors.push(text);
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
        if (/Content Security Policy/i.test(text)) cspErrors.push(text);
        errors.push(text);
      } else if (msg.method === "Log.entryAdded" && msg.params?.entry?.level === "error") {
        const text = msg.params.entry.text || "Log error";
        if (/Content Security Policy/i.test(text)) cspErrors.push(text);
        errors.push(text);
      }
    });

    await client.send("Page.enable", {}, sessionId);
    await client.send("Runtime.enable", {}, sessionId);
    await client.send("Log.enable", {}, sessionId);
    await client.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 2, mobile: true }, sessionId);
    await client.send("Emulation.setTouchEmulationEnabled", { enabled: true }, sessionId);
    await client.send("Emulation.setUserAgentOverride", { userAgent: sc.ua || DEFAULT_UA }, sessionId);

    const preloadJson = sc.preload ? JSON.stringify(sc.preload) : "null";
    await client.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        window.__cspViolations = [];
        window.addEventListener("securitypolicyviolation", (e) => {
          window.__cspViolations.push((e.blockedURI || "") + " " + (e.violatedDirective || ""));
        });
        const preload = ${preloadJson};
        if (preload && location.origin === "${STATIC_URL}" && !sessionStorage.getItem("__mc_preloaded")) {
          sessionStorage.setItem("__mc_preloaded", "1");
          for (const [k, v] of Object.entries(preload)) localStorage.setItem(k, v);
        }
      })();`,
    }, sessionId);

    await client.send("Page.navigate", { url: sc.url }, sessionId);

    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const ready = await client.send("Runtime.evaluate", {
        expression: `document.readyState === "complete" && Boolean(document.querySelector("#overlayRoot .overlay") || document.querySelector("#appStage .card, #appStage .segmented"))`,
        returnByValue: true,
      }, sessionId);
      if (ready?.result?.value) break;
      await sleep(100);
    }
    await sleep(500);

    for (const act of sc.actions) {
      await client.send("Runtime.evaluate", { expression: act.js, awaitPromise: true }, sessionId);
      await sleep(act.waitMs ?? 600);
    }

    const evalRes = await client.send("Runtime.evaluate", { expression: METRICS_EXPR, returnByValue: true, awaitPromise: true }, sessionId);
    const metrics = evalRes?.result?.value || {};

    let manifestCheck = null;
    if (sc.checkManifest && width === 360) {
      const man = await client.send("Page.getAppManifest", {}, sessionId);
      const inst = await client.send("Page.getInstallabilityErrors", {}, sessionId).catch(() => ({ installabilityErrors: [] }));
      manifestCheck = {
        url: man.url || "",
        errors: man.errors || [],
        installabilityErrors: inst.installabilityErrors || [],
      };
    }

    const layoutMetrics = await client.send("Page.getLayoutMetrics", {}, sessionId);
    const contentH = Math.min(4000, Math.max(800, Math.ceil(layoutMetrics?.cssContentSize?.height || 800)));
    const shot = await client.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height: contentH, scale: 1 },
    }, sessionId);
    const shotPath = path.join(OUT_DIR, `${sc.name}-${width}.png`);
    fs.writeFileSync(shotPath, Buffer.from(shot.data, "base64"));

    const filteredErrors = sc.ignoreKakaoErr ? errors.filter((e) => !/kakaotalk/i.test(e)) : errors;
    let passed = Boolean(sc.check(metrics));
    if (sc.cspControl) {
      // Only verify detector works
    } else if (sc.cspOnly) {
      passed = passed && cspErrors.length === 0;
    } else {
      passed = passed &&
        !metrics.overflowX &&
        (metrics.offenders?.length || 0) === 0 &&
        (metrics.smallTargets?.length || 0) === 0 &&
        filteredErrors.length === 0 &&
        cspErrors.length === 0;
      if (manifestCheck) {
        passed = passed && manifestCheck.errors.length === 0 && manifestCheck.url.endsWith("manifest.webmanifest");
      }
    }

    return {
      scenario: sc.name,
      width,
      passed,
      overflowX: metrics.overflowX,
      offenders: metrics.offenders,
      smallTargets: metrics.smallTargets,
      errors: sc.cspOnly ? cspErrors : filteredErrors,
      cspViolations: metrics.cspViolations,
      manifestCheck,
      screenshot: path.relative(ROOT_DIR, shotPath),
    };
  } finally {
    await client.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
  }
}

async function main() {
  if (await isPortOpen(`${STATIC_URL}/`) || await isPortOpen(`${MOCK_API_URL}/`)) {
    throw new Error("Ports 4173 or 8787 are already in use");
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const serveProc = spawn(process.execPath, [path.join(ROOT_DIR, "tools", "serve.mjs"), "4173"], { stdio: "ignore" });
  const apiProc = spawn(process.execPath, [path.join(ROOT_DIR, "tools", "mock-api.mjs"), "8787"], { stdio: "ignore" });
  let chrome = null;

  try {
    await waitForServer(`${STATIC_URL}/`, serveProc, "serve.mjs");
    await waitForServer(`${MOCK_API_URL}/api/config`, apiProc, "mock-api.mjs");
    chrome = await connectChrome(findChromePath());

    const results = [];
    for (const sc of SCENARIOS) {
      for (const w of sc.widths) {
        results.push(await runScenario(chrome.client, sc, w));
      }
    }

    const reportPath = path.join(OUT_DIR, "report.json");
    fs.writeFileSync(reportPath, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));

    console.log("Scenario                 Width  Pass   Overflow  Small  Errors");
    console.log("---------------------------------------------------------------");
    for (const r of results) {
      console.log(
        `${r.scenario.padEnd(24)} ${String(r.width).padEnd(6)} ${String(r.passed).padEnd(6)} ${String(r.overflowX).padEnd(9)} ${String(r.smallTargets?.length ?? 0).padEnd(6)} ${r.errors.length}`
      );
    }

    const failed = results.filter((r) => !r.passed);
    if (failed.length > 0) {
      console.error(`Failed ${failed.length} of ${results.length} runs. See ${reportPath}`);
      process.exitCode = 1;
    } else {
      console.log(`All ${results.length} mobile viewport runs passed.`);
    }
  } finally {
    try { await chrome?.client?.send("Browser.close"); } catch { /* ignore */ }
    chrome?.client?.close();
    try { chrome?.proc?.kill(); } catch { /* ignore */ }
    await sleep(150);
    if (chrome?.userDataDir) {
      try { fs.rmSync(chrome.userDataDir, { recursive: true, force: true }); } catch { /* best-effort */ }
    }
    try { serveProc.kill(); } catch { /* ignore */ }
    try { apiProc.kill(); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
