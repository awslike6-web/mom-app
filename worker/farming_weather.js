import { getKstDateString, getKstIsoString } from "./security.js";

export const WEATHER_CACHE_TTL_SEC = 10800; // 3 hours
export const KMA_TIMEOUT_MS = 5000;
export const OPEN_METEO_TIMEOUT_MS = 6000;
export const FROST_THRESHOLD_C = 3;

const KMA_BASE_SLOTS = [2, 5, 8, 11, 14, 17, 20, 23];
const memoryCache = new Map();

export function clearWeatherCache() {
  memoryCache.clear();
}

/**
 * Converts WGS84 latitude/longitude into KMA DFS grid coordinates (nx, ny) using LCC projection.
 */
export function latLonToKmaGrid(lat, lon) {
  if (lat === null || lat === undefined || lat === "" || lon === null || lon === undefined || lon === "") {
    return null;
  }
  const numLat = Number(lat);
  const numLon = Number(lon);
  if (!Number.isFinite(numLat) || !Number.isFinite(numLon)) {
    return null;
  }

  const RE = 6371.00877;
  const GRID = 5.0;
  const SLAT1 = 30.0;
  const SLAT2 = 60.0;
  const OLON = 126.0;
  const OLAT = 38.0;
  const XO = 43;
  const YO = 136;
  const DEGRAD = Math.PI / 180.0;

  const re = RE / GRID;
  const slat1 = SLAT1 * DEGRAD;
  const slat2 = SLAT2 * DEGRAD;
  const olon = OLON * DEGRAD;
  const olat = OLAT * DEGRAD;

  let sn = Math.tan(Math.PI * 0.25 + slat2 * 0.5) / Math.tan(Math.PI * 0.25 + slat1 * 0.5);
  sn = Math.log(Math.cos(slat1) / Math.cos(slat2)) / Math.log(sn);
  let sf = Math.tan(Math.PI * 0.25 + slat1 * 0.5);
  sf = (Math.pow(sf, sn) * Math.cos(slat1)) / sn;
  let ro = Math.tan(Math.PI * 0.25 + olat * 0.5);
  ro = (re * sf) / Math.pow(ro, sn);

  let ra = Math.tan(Math.PI * 0.25 + numLat * DEGRAD * 0.5);
  ra = (re * sf) / Math.pow(ra, sn);
  let theta = numLon * DEGRAD - olon;
  if (theta > Math.PI) theta -= 2.0 * Math.PI;
  if (theta < -Math.PI) theta += 2.0 * Math.PI;
  theta *= sn;

  return {
    nx: Math.floor(ra * Math.sin(theta) + XO + 0.5),
    ny: Math.floor(ro - ra * Math.cos(theta) + YO + 0.5),
  };
}

function getKstParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const map = {};
  for (const part of parts) {
    map[part.type] = part.value;
  }
  const hour = Number.parseInt(map.hour === "24" ? "0" : map.hour, 10);
  const minute = Number.parseInt(map.minute, 10);
  return {
    year: Number.parseInt(map.year, 10),
    month: Number.parseInt(map.month, 10),
    day: Number.parseInt(map.day, 10),
    hour: Number.isFinite(hour) ? hour : 0,
    minute: Number.isFinite(minute) ? minute : 0,
  };
}

/**
 * Computes KMA VilageFcst base_date (YYYYMMDD) and base_time (HH00) in KST.
 * KMA releases 3-hourly forecasts at 02:10, 05:10, ..., 23:10 KST.
 */
export function computeKmaBaseDateTime(date = new Date()) {
  const { year, month, day, hour, minute } = getKstParts(date);
  const effectiveMinutes = hour * 60 + minute - 10;

  if (effectiveMinutes < 120) {
    const prev = new Date(Date.UTC(year, month - 1, day - 1));
    const py = prev.getUTCFullYear();
    const pm = String(prev.getUTCMonth() + 1).padStart(2, "0");
    const pd = String(prev.getUTCDate()).padStart(2, "0");
    return { baseDate: `${py}${pm}${pd}`, baseTime: "2300" };
  }

  const effectiveHour = Math.floor(effectiveMinutes / 60);
  let chosen = KMA_BASE_SLOTS[0];
  for (const slot of KMA_BASE_SLOTS) {
    if (slot <= effectiveHour) chosen = slot;
  }

  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return {
    baseDate: `${year}${mm}${dd}`,
    baseTime: `${String(chosen).padStart(2, "0")}00`,
  };
}

function parseKmaPcp(raw) {
  const s = String(raw || "").trim();
  if (!s || s === "강수없음" || s === "-") return 0;
  if (s.includes("1mm 미만")) return 0.5;
  const rangeMatch = s.match(/(\d+(?:\.\d+)?)\s*~\s*(\d+(?:\.\d+)?)/);
  if (rangeMatch) {
    return (Number(rangeMatch[1]) + Number(rangeMatch[2])) / 2;
  }
  const numMatch = s.match(/(\d+(?:\.\d+)?)/);
  return numMatch ? Number(numMatch[1]) : 0;
}

function describeKmaCondition(sky, pty) {
  if (pty === 3) return { icon: "❄️", label: "눈" };
  if (pty === 2) return { icon: "🌨️", label: "비·눈" };
  if (pty === 1) return { icon: "🌧️", label: "비" };
  if (pty === 4) return { icon: "🌦️", label: "소나기" };
  if (sky === 4) return { icon: "☁️", label: "흐림" };
  if (sky === 3) return { icon: "⛅", label: "구름많음" };
  return { icon: "☀️", label: "맑음" };
}

function describeWmoCondition(code) {
  const c = Number(code);
  if (!Number.isFinite(c)) return { icon: "⛅", label: "날씨" };
  if (c === 0) return { icon: "☀️", label: "맑음" };
  if (c === 1 || c === 2) return { icon: "⛅", label: "구름조금" };
  if (c === 3 || c === 45 || c === 48) return { icon: "☁️", label: "흐림" };
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return { icon: "❄️", label: "눈" };
  if (c >= 95) return { icon: "⛈️", label: "천둥비" };
  if (c >= 51) return { icon: "🌧️", label: "비" };
  return { icon: "⛅", label: "구름" };
}

async function fetchWithTimeout(url, timeoutMs, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("timeout"), timeoutMs);
  try {
    return await fetchImpl(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function toYmdDotted(yyyymmdd) {
  const s = String(yyyymmdd || "");
  if (s.length !== 8) return s;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/**
 * Fetches KMA short-term forecast (getVilageFcst) and aggregates daily D+0..D+2 summaries.
 */
export async function fetchKmaShortTerm(lat, lon, apiKey, now = new Date(), fetchImpl = fetch) {
  const grid = latLonToKmaGrid(lat, lon);
  if (!grid || !apiKey) {
    throw new Error("KMA_PARAM_INVALID");
  }

  const { baseDate, baseTime } = computeKmaBaseDateTime(now);
  const params = new URLSearchParams({
    serviceKey: String(apiKey),
    pageNo: "1",
    numOfRows: "1000",
    dataType: "JSON",
    base_date: baseDate,
    base_time: baseTime,
    nx: String(grid.nx),
    ny: String(grid.ny),
  });

  const url = `https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getVilageFcst?${params.toString()}`;
  const res = await fetchWithTimeout(url, KMA_TIMEOUT_MS, fetchImpl);
  if (!res.ok) {
    throw new Error(`KMA_HTTP_${res.status}`);
  }

  const rawText = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("KMA_NON_JSON_OR_XML");
  }

  const resultCode = parsed?.response?.header?.resultCode;
  const items = parsed?.response?.body?.items?.item;
  if (resultCode !== "00" || !Array.isArray(items) || items.length === 0) {
    throw new Error(`KMA_RESULT_${resultCode || "EMPTY"}`);
  }

  const byDate = new Map();
  for (const row of items) {
    const dateKey = toYmdDotted(row?.fcstDate);
    if (!dateKey) continue;
    let bucket = byDate.get(dateKey);
    if (!bucket) {
      bucket = {
        date: dateKey,
        tmn: null,
        tmx: null,
        tmps: [],
        pcpSum: 0,
        popMax: 0,
        ptyCodes: [],
        skyCodes: [],
        rehs: [],
        wsdMax: null,
      };
      byDate.set(dateKey, bucket);
    }

    const cat = row.category;
    const val = row.fcstValue;
    const num = Number(val);

    if (cat === "TMN" && Number.isFinite(num)) bucket.tmn = num;
    else if (cat === "TMX" && Number.isFinite(num)) bucket.tmx = num;
    else if (cat === "TMP" && Number.isFinite(num)) bucket.tmps.push(num);
    else if (cat === "PCP") bucket.pcpSum += parseKmaPcp(val);
    else if (cat === "POP" && Number.isFinite(num)) bucket.popMax = Math.max(bucket.popMax, num);
    else if (cat === "PTY" && Number.isFinite(num)) bucket.ptyCodes.push(num);
    else if (cat === "SKY" && Number.isFinite(num)) bucket.skyCodes.push(num);
    else if (cat === "REH" && Number.isFinite(num)) bucket.rehs.push(num);
    else if (cat === "WSD" && Number.isFinite(num)) {
      bucket.wsdMax = bucket.wsdMax === null ? num : Math.max(bucket.wsdMax, num);
    }
  }

  const sortedDates = Array.from(byDate.keys()).sort();
  const days = new Map();
  for (const dateKey of sortedDates) {
    const b = byDate.get(dateKey);
    const tempMin = b.tmn !== null ? Math.round(b.tmn * 10) / 10 : (b.tmps.length ? Math.min(...b.tmps) : null);
    const tempMax = b.tmx !== null ? Math.round(b.tmx * 10) / 10 : (b.tmps.length ? Math.max(...b.tmps) : null);
    const pty = b.ptyCodes.find((p) => p > 0) || 0;
    const sky = b.skyCodes.length ? Math.max(...b.skyCodes) : 1;
    const cond = describeKmaCondition(sky, pty);
    const rehAvg = b.rehs.length ? Math.round(b.rehs.reduce((a, c) => a + c, 0) / b.rehs.length) : null;

    days.set(dateKey, {
      date: dateKey,
      source: "kma",
      icon: cond.icon,
      condition: cond.label,
      tempMin,
      tempMax,
      tempCurrent: b.tmps.length ? b.tmps[0] : null,
      pop: Math.round(b.popMax),
      pcpMm: Math.round(b.pcpSum * 10) / 10,
      reh: rehAvg,
      wsd: b.wsdMax !== null ? Math.round(b.wsdMax * 10) / 10 : null,
    });
  }

  return { baseDate, baseTime, grid, days };
}

/**
 * Fetches 7-day daily + current forecast from Open-Meteo in KST.
 */
export async function fetchOpenMeteoForecast(lat, lon, fetchImpl = fetch) {
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max",
    current: "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m",
    timezone: "Asia/Seoul",
    forecast_days: "7",
    wind_speed_unit: "ms",
  });

  const url = `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
  const res = await fetchWithTimeout(url, OPEN_METEO_TIMEOUT_MS, fetchImpl);
  if (!res.ok) {
    throw new Error(`OPEN_METEO_HTTP_${res.status}`);
  }

  const data = await res.json();
  const daily = data?.daily || {};
  const times = Array.isArray(daily.time) ? daily.time : [];
  const days = [];

  for (let i = 0; i < times.length; i += 1) {
    const cond = describeWmoCondition(daily.weather_code?.[i]);
    const tMin = typeof daily.temperature_2m_min?.[i] === "number" ? Math.round(daily.temperature_2m_min[i] * 10) / 10 : null;
    const tMax = typeof daily.temperature_2m_max?.[i] === "number" ? Math.round(daily.temperature_2m_max[i] * 10) / 10 : null;
    const pop = typeof daily.precipitation_probability_max?.[i] === "number"
      ? Math.round(daily.precipitation_probability_max[i])
      : 0;
    const pcpMm = typeof daily.precipitation_sum?.[i] === "number"
      ? Math.round(daily.precipitation_sum[i] * 10) / 10
      : 0;
    const wsd = typeof daily.wind_speed_10m_max?.[i] === "number"
      ? Math.round(daily.wind_speed_10m_max[i] * 10) / 10
      : null;

    days.push({
      date: times[i],
      source: "open-meteo",
      icon: cond.icon,
      condition: cond.label,
      tempMin: tMin,
      tempMax: tMax,
      pop,
      pcpMm,
      reh: i === 0 && typeof data?.current?.relative_humidity_2m === "number"
        ? Math.round(data.current.relative_humidity_2m)
        : null,
      wsd,
    });
  }

  const currentTemp = typeof data?.current?.temperature_2m === "number"
    ? Math.round(data.current.temperature_2m * 10) / 10
    : null;
  const currentCond = describeWmoCondition(data?.current?.weather_code);

  return {
    current: {
      temp: currentTemp,
      reh: typeof data?.current?.relative_humidity_2m === "number"
        ? Math.round(data.current.relative_humidity_2m)
        : null,
      wsd: typeof data?.current?.wind_speed_10m === "number"
        ? Math.round(data.current.wind_speed_10m * 10) / 10
        : null,
      icon: currentCond.icon,
      condition: currentCond.label,
    },
    days,
  };
}

function buildFrostWarning(days) {
  const nearDays = days.slice(0, 3);
  const coldDays = nearDays.filter((d) => typeof d.tempMin === "number" && d.tempMin <= FROST_THRESHOLD_C);
  if (coldDays.length === 0) {
    return { active: false, minTemp: null, dates: [], message: "" };
  }
  const minTemp = Math.min(...coldDays.map((d) => d.tempMin));
  const dates = coldDays.map((d) => d.date);
  return {
    active: true,
    minTemp,
    dates,
    message: `서리·저온 주의! 사흘 내 최저 ${minTemp}℃까지 내려갈 수 있어요. 여린 모종 덮개를 살펴 주세요.`,
  };
}

function buildSummaryLine(regionLabel, today, frostWarning) {
  const prefix = regionLabel ? `${regionLabel} ` : "";
  if (!today) return `${prefix}날씨 정보를 불러왔어요.`;
  const tempPart = today.tempCurrent !== null && today.tempCurrent !== undefined
    ? `${today.tempCurrent}℃`
    : (today.tempMax !== null ? `최고 ${today.tempMax}℃` : "");
  const rangePart = today.tempMin !== null && today.tempMax !== null
    ? `(${today.tempMin}°~${today.tempMax}°)`
    : "";
  const rainPart = today.pop >= 30 ? ` · 비 확률 ${today.pop}%` : "";
  const frostPart = frostWarning.active ? " · ❄️ 저온 주의" : "";
  return `${prefix}${today.icon} ${today.condition} ${tempPart} ${rangePart}${rainPart}${frostPart}`.replace(/\s+/g, " ").trim();
}

async function readWeatherCache(cacheKeyUrl) {
  const mem = memoryCache.get(cacheKeyUrl);
  if (mem && Date.now() - mem.savedAt < WEATHER_CACHE_TTL_SEC * 1000) {
    return mem.data;
  }
  try {
    const cache = globalThis.caches?.default;
    if (cache) {
      const hit = await cache.match(cacheKeyUrl);
      if (hit) {
        const parsed = await hit.json();
        memoryCache.set(cacheKeyUrl, { savedAt: Date.now(), data: parsed });
        return parsed;
      }
    }
  } catch {
    // Ignore Cache API errors in non-Worker runtimes
  }
  return null;
}

async function writeWeatherCache(cacheKeyUrl, data) {
  memoryCache.set(cacheKeyUrl, { savedAt: Date.now(), data });
  try {
    const cache = globalThis.caches?.default;
    if (cache) {
      await cache.put(
        cacheKeyUrl,
        new Response(JSON.stringify(data), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": `public, max-age=${WEATHER_CACHE_TTL_SEC}`,
          },
        })
      );
    }
  } catch {
    // Ignore Cache API errors
  }
}

/**
 * Returns hybrid 7-day weather forecast (D+0..D+2 KMA + D+3..D+6 Open-Meteo, Open-Meteo fallback)
 * with 3-hour caching and <= 3C frost warning. Returns null when coordinates are absent.
 */
export async function getFarmingWeather(
  env,
  { lat, lon, regionLabel = "" } = {},
  fetchImpl = fetch,
  now = new Date()
) {
  if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return null;
  }

  const kmaKey = typeof env?.KMA_API_KEY === "string" ? env.KMA_API_KEY.trim() : "";
  const cacheKeyUrl = `https://weather-cache.mom-app.internal/v1?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&kma=${kmaKey ? 1 : 0}`;
  const cached = await readWeatherCache(cacheKeyUrl);
  if (cached) {
    return { ...cached, regionLabel: regionLabel || cached.regionLabel, fromCache: true };
  }

  const [omResult, kmaResult] = await Promise.allSettled([
    fetchOpenMeteoForecast(lat, lon, fetchImpl),
    kmaKey ? fetchKmaShortTerm(lat, lon, kmaKey, now, fetchImpl) : Promise.reject(new Error("NO_KMA_KEY")),
  ]);

  const omData = omResult.status === "fulfilled" ? omResult.value : null;
  const kmaData = kmaResult.status === "fulfilled" ? kmaResult.value : null;
  let kmaFallback = false;

  if (kmaKey && kmaResult.status === "rejected") {
    kmaFallback = true;
    console.warn("KMA forecast fallback to Open-Meteo:", kmaResult.reason?.message || "upstream_error");
  }

  if (!omData && !kmaData) {
    return null;
  }

  const todayKst = getKstDateString(now);
  const omDaysMap = new Map((omData?.days || []).map((d) => [d.date, d]));
  const mergedDays = [];

  for (let i = 0; i < 7; i += 1) {
    const omDay = omData?.days?.[i];
    const dateKey = omDay?.date || (() => {
      const [y, m, d] = todayKst.split("-").map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d + i));
      return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
    })();
    const kmaDay = i <= 2 ? kmaData?.days?.get(dateKey) : null;
    const omMatch = omDaysMap.get(dateKey) || omDay;

    if (kmaDay) {
      mergedDays.push({
        date: dateKey,
        source: "kma",
        icon: kmaDay.icon,
        condition: kmaDay.condition,
        tempMin: kmaDay.tempMin ?? omMatch?.tempMin ?? null,
        tempMax: kmaDay.tempMax ?? omMatch?.tempMax ?? null,
        pop: kmaDay.pop ?? omMatch?.pop ?? 0,
        pcpMm: kmaDay.pcpMm ?? omMatch?.pcpMm ?? 0,
        reh: kmaDay.reh ?? omMatch?.reh ?? null,
        wsd: kmaDay.wsd ?? omMatch?.wsd ?? null,
      });
    } else if (omMatch) {
      mergedDays.push(omMatch);
    }
  }

  const firstDay = mergedDays[0] || null;
  const todaySummary = firstDay
    ? {
        ...firstDay,
        tempCurrent: omData?.current?.temp ?? kmaData?.days?.get(firstDay.date)?.tempCurrent ?? null,
        reh: firstDay.reh ?? omData?.current?.reh ?? null,
        wsd: firstDay.wsd ?? omData?.current?.wsd ?? null,
      }
    : null;

  const frostWarning = buildFrostWarning(mergedDays);
  const payload = {
    regionLabel,
    provider: kmaData ? "hybrid-kma" : "open-meteo",
    kmaFallback,
    fromCache: false,
    fetchedAt: getKstIsoString(now),
    today: todaySummary,
    summaryLine: buildSummaryLine(regionLabel, todaySummary, frostWarning),
    frostWarning,
    days: mergedDays,
  };

  await writeWeatherCache(cacheKeyUrl, payload);
  return payload;
}
