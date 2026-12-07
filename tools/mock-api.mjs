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

const SAFETY_DISCLAIMER =
  "실시간 매매용이 아닌 참고·위험 확인용이며, 기본 통과가 주가 상승을 보장하지 않습니다";

let stocks = [
  {
    id: "10000000-0000-4000-8000-000000000001",
    name: "한빛전자",
    ticker: "000101",
    market: "국내",
    group: "보유",
    price: 74500,
    changeRate: 2.35,
    currency: "KRW",
    riskLevel: "safe",
    oneLine: "반도체 수출 호조로 차분한 상승 흐름이에요.",
    memo: "배당금 들어오는 날 확인하기",
    active: true,
    briefingAt: "2026-12-07T10:30:00+09:00",
  },
  {
    id: "10000000-0000-4000-8000-000000000002",
    name: "미래바이오",
    ticker: "000202",
    market: "국내",
    group: "관심",
    price: 18400,
    changeRate: -3.15,
    currency: "KRW",
    riskLevel: "caution",
    oneLine: "최근 적자 상태라 한 번 더 살피셔야 해요.",
    memo: "",
    active: true,
    briefingAt: "2026-12-07T09:15:00+09:00",
  },
];
let nextStockSeq = stocks.length + 1;

function corsHeaders(origin) {
  const headers = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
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

  if (method === "GET" && pathname === "/api/stocks/overview") {
    const activeItems = stocks.filter((s) => s.active);
    return sendJson(
      res,
      200,
      {
        updatedAt: "2026-12-07T15:30:00+09:00",
        summaryText: `총 ${activeItems.length}종목 (보유 ${activeItems.filter((s) => s.group === "보유").length} · 관심 ${activeItems.filter((s) => s.group === "관심").length}) · 주의 신호 1종목이 있어요.`,
        items: activeItems.map(({ active: _a, ...rest }) => rest),
      },
      origin
    );
  }

  if (method === "GET" && pathname === "/api/stocks/search") {
    const q = (url.searchParams.get("q") || "").trim();
    const all = [
      { name: "한빛전자", ticker: "000101", market: "국내", exchange: "KOSPI" },
      { name: "초저가테마", ticker: "000999", market: "국내", exchange: "KOSDAQ" },
      { name: "글로벌클라우드", ticker: "ACME", market: "미국", exchange: "NASDAQ" },
    ];
    const filtered = all.filter((c) => c.name.includes(q) || c.ticker.toLowerCase().includes(q.toLowerCase()));
    return sendJson(res, 200, { candidates: filtered.length ? filtered : all }, origin);
  }

  if (method === "POST" && pathname === "/api/stocks/check") {
    const body = await readJson(req).catch(() => ({}));
    const isDanger = body.ticker === "000999";
    return sendJson(
      res,
      200,
      {
        quote: {
          name: body.name || "초저가테마",
          ticker: body.ticker || "000999",
          market: body.market || "국내",
          currency: body.market === "미국" ? "USD" : "KRW",
          price: isDanger ? 780 : 185.4,
          changeRate: isDanger ? 14.2 : 1.85,
        },
        risk: isDanger
          ? {
              level: "danger",
              label: "피하는 게 좋아요",
              badges: ["1,000원 미만 동전주", "소형주(1천억 미만)"],
              easyReasons: [
                "주가가 1,000원보다 낮아 가격 변동이 매우 클 수 있어요.",
                "회사 규모(시가총액 1,000억 미만)가 작아 가격 출렁임이 큽니다.",
              ],
              disclaimer: SAFETY_DISCLAIMER,
            }
          : {
              level: "safe",
              label: "눈에 띄는 위험 신호 없음",
              badges: [],
              easyReasons: ["거래 정지나 급등 과열 같은 큰 위험 신호는 보이지 않아요."],
              disclaimer: SAFETY_DISCLAIMER,
            },
        news: [{ title: "최근 실적 발표 및 사업 계획 안내", source: "모의뉴스", link: "https://example.com", pubDate: "2026-12-07" }],
        ...(body.includeAi ? {
          aiGuide: {
            summary3Lines: ["최근 큰 악재 없이 차분한 흐름이에요.", "거래량도 안정적인 편입니다.", "투자 전에는 여유 자금인지 먼저 확인하세요."],
            terms: [{ word: "시가총액", easy: "회사 전체 주식의 가격을 모두 더한 금액이에요." }],
          },
        } : {}),
      },
      origin
    );
  }

  if (method === "POST" && pathname === "/api/stocks/items") {
    const body = await readJson(req).catch(() => ({}));
    const existing = stocks.find((s) => s.ticker === body.ticker && s.market === body.market);
    if (existing) {
      const wasInactive = !existing.active;
      existing.active = true;
      existing.group = body.group || existing.group;
      if (body.memo) existing.memo = body.memo;
      return sendJson(res, 200, { ok: true, restored: wasInactive, alreadyExists: !wasInactive, item: existing }, origin);
    }
    const created = {
      id: `10000000-0000-4000-8000-${String(nextStockSeq++).padStart(12, "0")}`,
      name: body.name || "새 종목",
      ticker: body.ticker || "000303",
      market: body.market || "국내",
      group: body.group || "관심",
      price: 50000,
      changeRate: 0.5,
      currency: body.market === "미국" ? "USD" : "KRW",
      riskLevel: "safe",
      oneLine: "새로 담은 종목이에요.",
      memo: body.memo || "",
      active: true,
      briefingAt: "2026-12-07T15:30:00+09:00",
    };
    stocks.push(created);
    return sendJson(res, 201, { ok: true, restored: false, item: created }, origin);
  }

  const stockMatch = pathname.match(/^\/api\/stocks\/items\/([^/]+)$/);
  if (stockMatch && method === "PATCH") {
    const id = decodeURIComponent(stockMatch[1]);
    const body = await readJson(req).catch(() => ({}));
    const item = stocks.find((s) => s.id === id);
    if (!item) return sendJson(res, 404, { error: "Not found" }, origin);
    if (Object.hasOwn(body, "memo")) item.memo = String(body.memo || "");
    if (Object.hasOwn(body, "group")) item.group = String(body.group || "관심");
    return sendJson(res, 200, { ok: true, id }, origin);
  }

  if (stockMatch && method === "DELETE") {
    const id = decodeURIComponent(stockMatch[1]);
    const item = stocks.find((s) => s.id === id);
    if (!item) return sendJson(res, 404, { error: "Not found" }, origin);
    item.active = false;
    return sendJson(res, 200, { ok: true, id }, origin);
  }

  if (method === "POST" && pathname === "/api/stocks/briefing") {
    const body = await readJson(req).catch(() => ({}));
    const item = stocks.find((s) => s.id === body.id) || stocks[0];
    return sendJson(
      res,
      200,
      {
        risk: {
          level: item.riskLevel,
          label: item.riskLevel === "caution" ? "한 번 더 확인하세요" : "눈에 띄는 위험 신호 없음",
          badges: item.riskLevel === "caution" ? ["적자 기업"] : [],
          easyReasons:
            item.riskLevel === "caution"
              ? ["최근 실적 기준 이익을 내지 못하고 있는 적자 상태예요."]
              : ["거래 정지나 급등 과열 같은 큰 위험 신호는 보이지 않아요."],
          disclaimer: SAFETY_DISCLAIMER,
        },
        oneLine: item.oneLine,
        summary3Lines: [
          `${item.name}은(는) 최근 수출과 실적 소식이 함께 나오며 움직이고 있어요.`,
          "갑작스러운 악재 공시는 보이지 않고 거래량도 평범한 편이에요.",
          "단기 오르내림보다 회사 본업이 꾸준히 잘 되는지 천천히 보세요.",
        ],
        terms: [
          { word: "배당금", easy: "회사가 번 이익 중 일부를 주주에게 나누어 주는 돈이에요." },
          { word: "시가총액", easy: "회사 전체의 크기를 돈으로 나타낸 값이에요." },
        ],
        news: [
          { title: `${item.name} 분기 실적 및 사업 현황 안내`, source: "경제신문", link: "https://example.com/news1", pubDate: "2026-12-07" },
        ],
        cachedAt: item.briefingAt,
        fromCache: !body.forceRefresh,
      },
      origin
    );
  }

  if (method === "POST" && pathname === "/api/stocks/explain") {
    await new Promise((r) => setTimeout(r, 200));
    return sendJson(
      res,
      200,
      {
        summary3Lines: [
          "화면에 보이는 '유상증자'는 회사가 새 주식을 발행해 돈을 모은다는 뜻이에요.",
          "공장이나 기술에 투자하려고 돈을 모을 수도 있지만, 기존 주식 가치가 나눠질 수 있어요.",
          "따라서 왜 돈을 모으는지 공시 이유를 꼭 확인하셔야 해요.",
        ],
        terms: [
          { word: "유상증자", easy: "새 주식을 돈 받고 팔아 회사 자금을 늘리는 방법이에요." },
        ],
        caution: "단기간에 주가가 크게 흔들릴 수 있으니 서둘러 결정하지 마세요.",
      },
      origin
    );
  }

  return sendJson(res, 404, { error: "Not found" }, origin);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`mom-app mock-api listening on http://127.0.0.1:${port}`);
});
