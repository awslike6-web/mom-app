import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number.parseInt(process.argv[2] || "8787", 10) || 8787;
const expectedKey = process.argv[3] || "local-dev-key-1234";

const ALLOWED_ORIGINS = new Set([
  "http://localhost:4173",
  "http://127.0.0.1:4173",
]);

const seedRaw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "seed.json"), "utf8"));
let items = seedRaw.map((item, idx) => ({
  ...item,
  id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
}));
let nextSeq = items.length + 1;

function corsHeaders(origin) {
  const headers = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Family-Key",
    "Access-Control-Max-Age": "86400",
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function sendJson(res, status, data, origin) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...corsHeaders(origin),
  });
  res.end(JSON.stringify(data));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function formatMastery(count) {
  if (count <= 0) return "새 표현";
  if (count >= 5) return "익힘 완료";
  return `복습 중 (${count}/5)`;
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || "";
  const method = (req.method || "GET").toUpperCase();
  const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
  const pathname = url.pathname.replace(/\/+$/, "") || "/";

  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return sendJson(res, 403, { error: "Origin not allowed" }, "");
  }

  if (method === "OPTIONS") {
    res.writeHead(204, corsHeaders(origin));
    res.end();
    return;
  }

  if ((req.headers["x-family-key"] || "") !== expectedKey) {
    return sendJson(res, 401, { error: "Unauthorized" }, origin);
  }

  if (method === "GET" && pathname === "/api/config") {
    return sendJson(
      res,
      200,
      {
        config: {
          configName: "기본 설정",
          appTitle: "생활 비서 (로컬)",
          activeTabs: ["영어", "주식", "농사"],
          fontScale: 1.2,
          ttsRate: 0.85,
          dailyLimit: 5,
          farmRegion: "",
          stockWatchlist: "",
        },
      },
      origin
    );
  }

  if (method === "GET" && pathname === "/api/english/items") {
    return sendJson(res, 200, { items }, origin);
  }

  if (method === "POST" && pathname === "/api/english/items") {
    const body = await readJson(req).catch(() => null);
    const list = Array.isArray(body) ? body : body?.items || [];
    const results = [];
    let createdCount = 0;
    let deduplicatedCount = 0;

    for (const raw of list) {
      const term = String(raw?.term || "").trim();
      const meaning = String(raw?.meaning || "").trim();
      if (!term || !meaning) continue;
      const existing = items.find((it) => it.term.toLowerCase() === term.toLowerCase());
      if (existing) {
        deduplicatedCount += 1;
        results.push({ ...existing, deduplicated: true });
        continue;
      }
      const created = {
        id: `00000000-0000-4000-8000-${String(nextSeq++).padStart(12, "0")}`,
        term,
        meaning,
        nuance: String(raw?.nuance || "").trim(),
        example: String(raw?.example || "").trim(),
        exampleKo: String(raw?.exampleKo || "").trim(),
        unit: String(raw?.unit || "직접 추가").trim(),
        source: String(raw?.source || "직접 추가").trim(),
        mastery: "새 표현",
        lastReviewedAt: "",
        reviewCount: 0,
        createdTime: new Date().toISOString(),
      };
      items.unshift(created);
      createdCount += 1;
      results.push({ ...created, deduplicated: false });
    }
    return sendJson(res, createdCount > 0 ? 201 : 200, { items: results, createdCount, deduplicatedCount }, origin);
  }

  const patchMatch = pathname.match(/^\/api\/english\/items\/([^/]+)$/);
  if (method === "PATCH" && patchMatch) {
    const id = decodeURIComponent(patchMatch[1]);
    const body = await readJson(req).catch(() => ({}));
    const idx = items.findIndex((it) => it.id === id);
    if (idx === -1) return sendJson(res, 404, { error: "Item not found" }, origin);

    const item = items[idx];
    const outcome = body.outcome;
    const reviewedDate = body.reviewedDate || "2026-12-07";

    if (outcome === "again") {
      return sendJson(
        res,
        200,
        {
          ok: true,
          id,
          outcome: "again",
          alreadyReviewedToday: false,
          reviewCount: item.reviewCount,
          lastReviewedAt: item.lastReviewedAt,
          mastery: item.mastery,
        },
        origin
      );
    }

    if (item.lastReviewedAt === reviewedDate) {
      return sendJson(
        res,
        200,
        {
          ok: true,
          id,
          outcome: "know",
          alreadyReviewedToday: true,
          reviewCount: item.reviewCount,
          lastReviewedAt: item.lastReviewedAt,
          mastery: item.mastery,
        },
        origin
      );
    }

    const nextCount = (item.reviewCount || 0) + 1;
    const nextMastery = formatMastery(nextCount);
    items[idx] = { ...item, reviewCount: nextCount, lastReviewedAt: reviewedDate, mastery: nextMastery };
    return sendJson(
      res,
      200,
      {
        ok: true,
        id,
        outcome: "know",
        alreadyReviewedToday: false,
        reviewCount: nextCount,
        lastReviewedAt: reviewedDate,
        mastery: nextMastery,
      },
      origin
    );
  }

  if (method === "POST" && pathname === "/api/english/analyze") {
    await new Promise((r) => setTimeout(r, 300));
    return sendJson(
      res,
      200,
      {
        modelUsed: "mock",
        items: [
          {
            term: "Excuse me, could you help me?",
            meaning: "실례지만, 좀 도와주시겠어요?",
            nuance: "도움이 필요할 때 공손하게 말을 거는 표현이에요.",
            example: "Excuse me, could you help me find the exit?",
            exampleKo: "실례지만 출구 찾는 걸 도와주시겠어요?",
            unit: "일상 표현",
            source: "모의 분석",
          },
          {
            term: "No problem at all.",
            meaning: "전혀 문제없어요 / 천만에요.",
            nuance: "상대방의 감사나 부탁에 기분 좋게 답할 때 써요.",
            example: "Thank you for waiting. — No problem at all.",
            exampleKo: "기다려 주셔서 감사해요. — 전혀 괜찮아요.",
            unit: "제미나이 회화",
            source: "모의 분석",
          },
        ],
      },
      origin
    );
  }

  return sendJson(res, 404, { error: "Not found" }, origin);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`mom-app mock-api listening on http://127.0.0.1:${port}`);
});
