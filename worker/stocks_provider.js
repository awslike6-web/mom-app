import { ValidationError } from "./notion.js";
import { sanitizeText } from "./security.js";

export const SAFETY_DISCLAIMER =
  "실시간 매매용이 아닌 참고·위험 확인용이며, 기본 통과가 주가 상승을 보장하지 않습니다";

const DEFAULT_FETCH_TIMEOUT_MS = 8000;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const LEVERAGED_OR_INVERSE_TICKERS = new Set([
  "TQQQ", "SQQQ", "SOXL", "SOXS", "UPRO", "SPXU", "SPXL", "SPXS",
  "QLD", "QID", "SSO", "SDS", "LABU", "LABD", "FNGU", "FNGD",
  "TSLL", "TSLS", "NVDL", "NVDS", "CONL", "MSTX", "MSTU",
  "UVXY", "SVXY", "YINN", "YANG", "TMF", "TMV",
]);

const LEVERAGED_OR_INVERSE_REGEX =
  /(?:^|[^a-z0-9])[-+]?[23]x(?:$|[^a-z0-9])|UltraPro|UltraShort|Direxion Daily|Inverse|\bBear\b|Leveraged|2배|3배|인버스|레버리지/i;

const KR_NEWS_CAUTION_REGEX =
  /유상증자|전환사채|\bCB\b|신주인수권부사채|\bBW\b|횡령|배임|불성실공시|상장폐지|(?:무상|유상)?감자\s*(?:결정|공시|발표|추진)|무상감자|유상감자|감자결정|거래정지/i;

const US_NEWS_CAUTION_REGEX =
  /offering|dilution|delisting|bankruptcy|sec investigation|유상증자|상장폐지/i;

const KR_WARNING_LEVELS = {
  danger: ["관리종목", "투자경고", "투자위험", "거래정지"],
  caution: ["투자주의"],
};

/**
 * Normalizes a 6-digit Korean stock ticker, or returns "" if invalid.
 */
export function normalizeKoreanTicker(raw) {
  const clean = String(raw || "").trim().toUpperCase().replace(/\.(KS|KQ)$/i, "");
  return /^\d{6}$/.test(clean) ? clean : "";
}

/**
 * Normalizes a US ticker by stripping Naver exchange suffixes (.O, .N, .A, .K, .Q).
 */
export function normalizeUsTicker(raw) {
  const clean = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\.(O|N|A|K|Q)$/i, "");
  return /^[A-Z0-9][A-Z0-9.-]{0,11}$/.test(clean) ? clean : "";
}

/**
 * Normalizes a ticker symbol according to market ("국내" | "미국").
 */
export function normalizeTicker(raw, market = "") {
  if (market === "국내") return normalizeKoreanTicker(raw);
  if (market === "미국") return normalizeUsTicker(raw);
  const kr = normalizeKoreanTicker(raw);
  if (kr) return kr;
  return normalizeUsTicker(raw);
}

/**
 * Detects leveraged or inverse US ETFs from ticker symbol or fund name.
 */
export function isLeveragedOrInverseUsEtf(ticker, name = "") {
  const cleanTicker = normalizeUsTicker(ticker);
  if (cleanTicker && LEVERAGED_OR_INVERSE_TICKERS.has(cleanTicker)) {
    return true;
  }
  return LEVERAGED_OR_INVERSE_REGEX.test(`${cleanTicker} ${name || ""}`);
}

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("timeout"), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function parseNumeric(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const str = String(raw || "").replace(/,/g, "").replace(/%/g, "").trim();
  if (!str || str === "-" || str === "N/A") return null;
  const match = str.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const val = Number.parseFloat(match[0]);
  return Number.isFinite(val) ? val : null;
}

/**
 * Parses Korean financial amount text (e.g. "1조 2,300억", "850억", "400백만") into 억원.
 */
export function parseKoreanAmountToEok(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const str = String(raw || "").replace(/,/g, "").replace(/\s+/g, "").trim();
  if (!str || str === "-" || str === "N/A") return null;

  let totalEok = 0;
  let matched = false;

  const joMatch = str.match(/(-?\d+(?:\.\d+)?)조/);
  if (joMatch) {
    totalEok += Number.parseFloat(joMatch[1]) * 10000;
    matched = true;
  }

  const eokMatch = str.match(/(-?\d+(?:\.\d+)?)억/);
  if (eokMatch) {
    totalEok += Number.parseFloat(eokMatch[1]);
    matched = true;
  }

  const baekmanMatch = str.match(/(-?\d+(?:\.\d+)?)백만/);
  if (baekmanMatch) {
    totalEok += Number.parseFloat(baekmanMatch[1]) / 100;
    matched = true;
  }

  if (matched) return Number(totalEok.toFixed(2));
  return parseNumeric(str);
}

/**
 * Parses a single Naver Finance autocomplete entry into a normalized candidate object.
 */
export function parseNaverAutocompleteItem(entry) {
  if (!entry || typeof entry !== "object") return null;
  const name = sanitizeText(entry.name || entry.stockName || entry.itemName, 100);
  const rawCode = sanitizeText(entry.code || entry.reutersCode || entry.symbolCode, 30);
  const nation = String(entry.nationCode || "").toUpperCase();
  const typeCode = String(entry.typeCode || entry.marketName || "").toUpperCase();
  if (!name || !rawCode) return null;

  const isUs =
    nation === "USA" ||
    /^(NASDAQ|NYSE|AMEX)$/.test(typeCode) ||
    /\.(O|N|A|K|Q)$/i.test(rawCode);

  if (isUs) {
    const ticker = normalizeUsTicker(rawCode);
    if (!ticker) return null;
    return {
      name,
      ticker,
      market: "미국",
      exchange: typeCode || "US",
    };
  }

  const isKorean =
    nation === "KOR" ||
    /^(KOSPI|KOSDAQ|KONEX|ETF|ETN)$/.test(typeCode) ||
    /^\d{6}$/.test(rawCode);

  if (isKorean) {
    const ticker = normalizeKoreanTicker(rawCode);
    if (!ticker) return null;
    return {
      name,
      ticker,
      market: "국내",
      exchange: typeCode || "KRX",
    };
  }

  return null;
}

function parseYahooSearchItem(quote) {
  if (!quote || typeof quote !== "object") return null;
  const rawSymbol = String(quote.symbol || "").trim().toUpperCase();
  const name = sanitizeText(quote.shortname || quote.longname || quote.name || rawSymbol, 100);
  const exchange = sanitizeText(quote.exchDisp || quote.exchange || "", 20).toUpperCase();
  if (!rawSymbol || !name) return null;

  if (/\.(KS|KQ)$/i.test(rawSymbol)) {
    const ticker = normalizeKoreanTicker(rawSymbol);
    if (!ticker) return null;
    return {
      name,
      ticker,
      market: "국내",
      exchange: rawSymbol.endsWith(".KQ") ? "KOSDAQ" : "KOSPI",
    };
  }

  if (quote.quoteType && !["EQUITY", "ETF"].includes(String(quote.quoteType).toUpperCase())) {
    return null;
  }

  const ticker = normalizeUsTicker(rawSymbol);
  if (!ticker || ticker.includes(".")) return null;
  return {
    name,
    ticker,
    market: "미국",
    exchange: exchange || "US",
  };
}

/**
 * Searches domestic and US stocks via Naver autocomplete with Yahoo Finance fallback.
 */
export async function searchStocks(query, fetchImpl = fetch) {
  const clean = sanitizeText(query, 80);
  if (!clean) {
    throw new ValidationError(400, "검색어를 입력해 주세요.");
  }

  const deduped = [];
  const seen = new Set();
  const pushCandidate = (cand) => {
    if (!cand || deduped.length >= 5) return;
    const key = `${cand.market}:${cand.ticker}`;
    if (seen.has(key)) return;
    seen.add(key);
    deduped.push(cand);
  };

  try {
    const naverUrl = `https://ac.stock.naver.com/ac?q=${encodeURIComponent(clean)}&target=stock`;
    const res = await fetchWithTimeout(fetchImpl, naverUrl, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    });
    if (res.ok) {
      const data = await res.json();
      const rawList = Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.results)
          ? data.results
          : [];
      for (const item of rawList) {
        pushCandidate(parseNaverAutocompleteItem(item));
      }
    }
  } catch {
    // Fall back to Yahoo Finance search
  }

  if (deduped.length === 0) {
    try {
      const yahooUrl = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(clean)}&quotesCount=8&newsCount=0`;
      const res = await fetchWithTimeout(fetchImpl, yahooUrl, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      });
      if (res.ok) {
        const data = await res.json();
        for (const q of data?.quotes || []) {
          pushCandidate(parseYahooSearchItem(q));
        }
      }
    } catch {
      // Return empty candidates cleanly
    }
  }

  return deduped;
}

function extractKrWarnings(basic, integration) {
  const found = new Set();
  const haystacks = [
    basic?.stockEndType,
    basic?.marketStatus,
    basic?.investmentWarningType,
    basic?.manageYn === "Y" ? "관리종목" : "",
    basic?.haltYn === "Y" ? "거래정지" : "",
    integration?.stockEndType,
    integration?.investmentWarningType,
  ];
  for (const info of integration?.totalInfos || []) {
    haystacks.push(info?.key, info?.value, info?.code);
  }
  const joined = haystacks.filter(Boolean).join(" ");
  for (const label of [...KR_WARNING_LEVELS.danger, ...KR_WARNING_LEVELS.caution]) {
    if (joined.includes(label)) found.add(label);
  }
  return Array.from(found);
}

/**
 * Fetches domestic stock quote and risk metrics from Naver mobile stock APIs.
 */
export async function fetchKoreanQuote(code, fetchImpl = fetch) {
  const ticker = normalizeKoreanTicker(code);
  if (!ticker) {
    throw new ValidationError(400, "국내 종목 코드는 6자리 숫자여야 해요.");
  }

  const headers = { "User-Agent": USER_AGENT, Accept: "application/json" };
  const base = `https://m.stock.naver.com/api/stock/${ticker}`;
  const [basicRes, integRes, priceRes] = await Promise.all([
    fetchWithTimeout(fetchImpl, `${base}/basic`, { headers }),
    fetchWithTimeout(fetchImpl, `${base}/integration`, { headers }).catch(() => null),
    fetchWithTimeout(fetchImpl, `${base}/price?pageSize=6&page=1`, { headers }).catch(() => null),
  ]);

  if (!basicRes.ok) {
    const err = new Error("UPSTREAM_ERROR");
    err.upstreamStatus = basicRes.status;
    throw err;
  }

  const basic = await basicRes.json();
  const integration = integRes && integRes.ok ? await integRes.json() : {};
  const prices = priceRes && priceRes.ok ? await priceRes.json() : [];

  const price = parseNumeric(basic?.closePrice);
  let changeRate = parseNumeric(basic?.fluctuationsRatio);
  const directionCode = String(basic?.compareToPreviousPrice?.code || "");
  if (changeRate !== null && (directionCode === "4" || directionCode === "5") && changeRate > 0) {
    changeRate = -changeRate;
  }

  const totalInfos = Array.isArray(integration?.totalInfos) ? integration.totalInfos : [];
  const findInfo = (codeKey, titleHint) =>
    totalInfos.find((i) => i?.code === codeKey || String(i?.key || "").includes(titleHint));

  const marketCapInfo = findInfo("marketValue", "시가총액");
  const tradingValInfo = findInfo("accumulatedTradingValue", "거래대금");
  const perInfo = findInfo("per", "PER");
  const epsInfo = findInfo("eps", "EPS");

  const marketCapEok = parseKoreanAmountToEok(marketCapInfo?.value);
  const tradingValueEok = parseKoreanAmountToEok(tradingValInfo?.value);
  const per = parseNumeric(perInfo?.value);
  const eps = parseNumeric(epsInfo?.value);
  const isLossMaking =
    (per !== null && per < 0) ||
    (eps !== null && eps < 0) ||
    /적자/.test(String(perInfo?.value || ""));

  let change5dRate = null;
  if (Array.isArray(prices) && prices.length >= 2) {
    const latestClose = parseNumeric(prices[0]?.closePrice);
    const oldestClose = parseNumeric(prices[Math.min(5, prices.length - 1)]?.closePrice);
    if (latestClose !== null && oldestClose !== null && oldestClose > 0) {
      change5dRate = Number((((latestClose - oldestClose) / oldestClose) * 100).toFixed(2));
    }
  }

  return {
    name: sanitizeText(basic?.stockName, 100) || ticker,
    ticker,
    market: "국내",
    currency: "KRW",
    price,
    changeRate,
    change5dRate,
    marketCapEok,
    tradingValueEok,
    per,
    isLossMaking,
    warnings: extractKrWarnings(basic, integration),
    isLeveragedOrInverse: false,
  };
}

/**
 * Fetches US stock quote and 5-day trend metrics from Yahoo Finance chart API.
 */
export async function fetchUsQuote(symbol, fetchImpl = fetch) {
  const ticker = normalizeUsTicker(symbol);
  if (!ticker) {
    throw new ValidationError(400, "미국 종목 티커를 다시 확인해 주세요.");
  }

  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=5d&interval=1d`;
  const res = await fetchWithTimeout(fetchImpl, url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
  });

  if (!res.ok) {
    const err = new Error("UPSTREAM_ERROR");
    err.upstreamStatus = res.status;
    throw err;
  }

  const data = await res.json();
  const result = data?.chart?.result?.[0];
  if (!result || !result.meta) {
    throw new ValidationError(404, "미국 종목 시세를 찾지 못했어요.");
  }

  const meta = result.meta;
  const rawCloses = result?.indicators?.quote?.[0]?.close || [];
  const closes = rawCloses.filter((v) => typeof v === "number" && Number.isFinite(v));

  const price =
    typeof meta.regularMarketPrice === "number"
      ? meta.regularMarketPrice
      : closes.length > 0
        ? closes[closes.length - 1]
        : null;

  const prevClose =
    typeof meta.regularMarketPreviousClose === "number" && meta.regularMarketPreviousClose > 0
      ? meta.regularMarketPreviousClose
      : typeof meta.previousClose === "number" && meta.previousClose > 0
        ? meta.previousClose
        : closes.length >= 2 && closes[closes.length - 2] > 0
          ? closes[closes.length - 2]
          : null;

  const changeRate =
    price !== null && prevClose !== null
      ? Number((((price - prevClose) / prevClose) * 100).toFixed(2))
      : null;

  const base5dClose =
    typeof meta.chartPreviousClose === "number" && meta.chartPreviousClose > 0
      ? meta.chartPreviousClose
      : closes.length >= 2 && closes[0] > 0
        ? closes[0]
        : null;

  let change5dRate = null;
  if (base5dClose !== null && price !== null && (closes.length >= 2 || typeof meta.chartPreviousClose === "number")) {
    change5dRate = Number((((price - base5dClose) / base5dClose) * 100).toFixed(2));
  }

  const volumes = (result?.indicators?.quote?.[0]?.volume || []).filter(
    (v) => typeof v === "number" && Number.isFinite(v)
  );
  const name = sanitizeText(meta.shortName || meta.longName || ticker, 100) || ticker;

  return {
    name,
    ticker,
    market: "미국",
    currency: sanitizeText(meta.currency, 10) || "USD",
    price,
    changeRate,
    change5dRate,
    volume: volumes.length > 0 ? volumes[volumes.length - 1] : null,
    marketCapEok: null,
    tradingValueEok: null,
    per: null,
    isLossMaking: false,
    warnings: [],
    isLeveragedOrInverse: isLeveragedOrInverseUsEtf(ticker, name),
  };
}

/**
 * Fetches quote data for either domestic or US market.
 */
export async function fetchStockQuote(ticker, market, fetchImpl = fetch) {
  return market === "미국"
    ? fetchUsQuote(ticker, fetchImpl)
    : fetchKoreanQuote(ticker, fetchImpl);
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .trim();
}

function extractXmlTag(block, tagName) {
  const match = block.match(new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i"));
  return match ? decodeXmlEntities(match[1]) : "";
}

export function sanitizeHttpUrl(raw, maxLen = 400) {
  const str = String(raw || "").trim();
  if (!str || str.length > maxLen || !/^https?:\/\//i.test(str)) return "";
  return str;
}

/**
 * Parses Google News RSS XML into top N lightweight news item objects.
 */
export function parseGoogleNewsRss(xml, maxItems = 8) {
  const items = [];
  const itemMatches = String(xml || "").matchAll(/<item>([\s\S]*?)<\/item>/gi);
  for (const match of itemMatches) {
    if (items.length >= maxItems) break;
    const block = match[1];
    const title = sanitizeText(extractXmlTag(block, "title"), 240);
    const link = sanitizeHttpUrl(extractXmlTag(block, "link"), 400);
    const pubDate = sanitizeText(extractXmlTag(block, "pubDate"), 80);
    const source = sanitizeText(extractXmlTag(block, "source"), 80);
    if (!title) continue;
    items.push({ title, source, link, pubDate });
  }
  return items;
}

/**
 * Fetches recent 3-day stock headlines from Google News RSS without article body crawling.
 */
export async function fetchStockNews(name, ticker, market = "국내", fetchImpl = fetch) {
  const searchTerm = sanitizeText(name, 80) || normalizeTicker(ticker, market);
  if (!searchTerm) return [];
  const query = `${searchTerm} 주가 when:3d`;
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=ko&gl=KR&ceid=KR:ko`;

  try {
    const res = await fetchWithTimeout(fetchImpl, url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/rss+xml, application/xml, text/xml" },
    });
    if (!res.ok) return [];
    const xml = await res.text();
    return parseGoogleNewsRss(xml, 8);
  } catch {
    return [];
  }
}

/**
 * Pure rule-based 5-second safety traffic light evaluator (no LLM dependency).
 */
export function evaluateStockRisk(quote, news = []) {
  if (!quote || typeof quote.price !== "number" || !Number.isFinite(quote.price)) {
    return {
      level: "unknown",
      label: "시세를 확인 못 했어요",
      badges: [],
      easyReasons: ["시세 정보를 불러오지 못해 안전 신호등을 확인하지 못했어요. 잠시 후 다시 눌러 주세요."],
      disclaimer: SAFETY_DISCLAIMER,
    };
  }
  const q = quote;
  const market = q.market === "미국" ? "미국" : "국내";
  const warnings = Array.isArray(q.warnings) ? q.warnings : [];
  const newsList = Array.isArray(news) ? news : [];

  const dangerReasons = [];
  const cautionReasons = [];
  const badges = [];

  if (market === "국내") {
    for (const flag of KR_WARNING_LEVELS.danger) {
      if (warnings.includes(flag)) {
        badges.push(flag);
        dangerReasons.push(`거래소에서 '${flag}'으로 지정된 종목이에요.`);
      }
    }
    if (typeof q.price === "number" && q.price > 0 && q.price < 1000) {
      badges.push("1,000원 미만 동전주");
      dangerReasons.push("주가가 1,000원보다 낮아 가격 변동이 매우 클 수 있어요.");
    }
    if (typeof q.marketCapEok === "number" && q.marketCapEok < 1000) {
      badges.push("소형주(1천억 미만)");
      dangerReasons.push("회사 규모(시가총액 1,000억 미만)가 작아 가격 출렁임이 큽니다.");
    }
    if (typeof q.tradingValueEok === "number" && q.tradingValueEok < 5) {
      badges.push("거래대금 매우 적음");
      dangerReasons.push("하루 거래 금액(5억 미만)이 적어 원할 때 팔기 어려울 수 있어요.");
    }
    if (typeof q.change5dRate === "number" && q.change5dRate >= 40) {
      badges.push("5일 +40% 급등");
      dangerReasons.push("최근 5일 동안 40% 넘게 급등해 뒤늦게 따라 사면 위험할 수 있어요.");
    }

    if (warnings.includes("투자주의")) {
      badges.push("투자주의");
      cautionReasons.push("거래소에서 '투자주의' 안내가 붙은 종목이에요.");
    }
    if (typeof q.changeRate === "number" && Math.abs(q.changeRate) >= 10) {
      badges.push("하루 ±10% 이상 변동");
      cautionReasons.push("오늘 하루 가격 오르내림(10% 이상)이 아주 큽니다.");
    }
    if ((typeof q.per === "number" && q.per < 0) || q.isLossMaking) {
      badges.push("적자 기업");
      cautionReasons.push("최근 실적 기준 이익을 내지 못하고 있는 적자 상태예요.");
    }
    const matchedNews = newsList.find((n) => KR_NEWS_CAUTION_REGEX.test(n?.title || ""));
    if (matchedNews) {
      badges.push("주의 뉴스 키워드");
      cautionReasons.push("최근 뉴스에 유상증자·감자·공시 등 꼭 확인할 내용이 있어요.");
    }
  } else {
    if (typeof q.price === "number" && q.price > 0 && q.price < 5) {
      badges.push("$5 미만 페니스톡");
      dangerReasons.push("주가가 5달러 미만이라 가격 변동과 상장 유지 위험이 큽니다.");
    }
    if (q.isLeveragedOrInverse || isLeveragedOrInverseUsEtf(q.ticker, q.name)) {
      badges.push("레버리지·인버스 ETF");
      dangerReasons.push("하루 변동폭을 2~3배로 키우거나 반대로 움직여 장기 보유에 위험해요.");
    }
    if (typeof q.change5dRate === "number" && q.change5dRate >= 40) {
      badges.push("5일 +40% 급등");
      dangerReasons.push("최근 5일 동안 40% 넘게 급등해 단기 과열 위험이 있어요.");
    }

    if (typeof q.changeRate === "number" && Math.abs(q.changeRate) >= 7) {
      badges.push("하루 ±7% 이상 변동");
      cautionReasons.push("오늘 하루 가격 변동폭(7% 이상)이 평소보다 큽니다.");
    }
    const matchedNews = newsList.find((n) => US_NEWS_CAUTION_REGEX.test(n?.title || ""));
    if (matchedNews) {
      badges.push("주의 뉴스 키워드");
      cautionReasons.push("최근 뉴스에 유상증자(희석)·상장폐지 등 주의할 소식이 있어요.");
    }
  }

  let level = "safe";
  let label = "눈에 띄는 위험 신호 없음";
  let easyReasons = ["거래 정지나 급등 과열 같은 큰 위험 신호는 보이지 않아요."];

  if (dangerReasons.length > 0) {
    level = "danger";
    label = "피하는 게 좋아요";
    easyReasons = [...dangerReasons, ...cautionReasons];
  } else if (cautionReasons.length > 0) {
    level = "caution";
    label = "한 번 더 확인하세요";
    easyReasons = cautionReasons;
  }

  return {
    level,
    label,
    badges: Array.from(new Set(badges)),
    easyReasons,
    disclaimer: SAFETY_DISCLAIMER,
  };
}
