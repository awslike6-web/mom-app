import { parseImagePayload } from "./analyzer.js";
import { handleFarmAiDiagnose, handleFarmAiGuide, handleFarmAiParse } from "./farming_ai.js";
import { getFarmingWeather } from "./farming_weather.js";
import { MAX_PAGINATION_LOOPS, ValidationError, callNotion } from "./notion.js";
import { buildCorsHeaders, getKstDateString, isValidPageId, isValidYmd, normalizeId, sanitizeText } from "./security.js";

export { handleFarmAiDiagnose, handleFarmAiGuide, handleFarmAiParse };

export const ALLOWED_CROP_STATUSES = ["재배중", "휴식", "완료"];
export const ALLOWED_FARM_ACTIONS = ["물주기", "거름·약", "수확", "손질", "메모"];
export const PHOTO_KEY_REGEX =
  /^farming\/\d{4}\/\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$/i;

const CROP_STATUS_ORDER = new Map([
  ["재배중", 0],
  ["휴식", 1],
  ["완료", 2],
]);

const MIME_TO_EXT = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

const EXT_TO_MIME = new Map([
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
]);

function extractPlainText(richTextArr) {
  if (!Array.isArray(richTextArr)) return "";
  return richTextArr.map((t) => t?.plain_text || "").join("").trim();
}

function richTextProp(value, maxLen = 1500) {
  const text = sanitizeText(value, maxLen);
  return { rich_text: text ? [{ text: { content: text } }] : [] };
}

function requireFarmDbs(env) {
  const cropsDbId = normalizeId(env?.NOTION_FARM_CROPS_DB_ID);
  const logsDbId = normalizeId(env?.NOTION_FARM_LOGS_DB_ID);
  if (!env?.NOTION_TOKEN || !cropsDbId || !logsDbId) {
    throw new ValidationError(503, "농사 기록 저장소가 아직 준비되지 않았어요.");
  }
  return { cropsDbId, logsDbId };
}

function requireCropsDb(env) {
  const cropsDbId = normalizeId(env?.NOTION_FARM_CROPS_DB_ID);
  if (!env?.NOTION_TOKEN || !cropsDbId) {
    throw new ValidationError(503, "재배 작물 저장소가 아직 준비되지 않았어요.");
  }
  return cropsDbId;
}

export function hasPhotoBucket(env) {
  return Boolean(
    env?.FARM_PHOTOS &&
      typeof env.FARM_PHOTOS.put === "function" &&
      typeof env.FARM_PHOTOS.get === "function"
  );
}

/**
 * Maps a Notion 재배 작물 page to normalized crop DTO.
 */
export function mapFarmCropPage(page) {
  const props = page?.properties || {};
  const rawStatus = props["상태"]?.select?.name || "재배중";
  const status = ALLOWED_CROP_STATUSES.includes(rawStatus) ? rawStatus : "재배중";
  const plantedDate = typeof props["심은 날"]?.date?.start === "string"
    ? props["심은 날"].date.start.slice(0, 10)
    : "";

  return {
    id: page.id,
    name: extractPlainText(props["작물명"]?.title),
    status,
    plantedDate,
    zone: extractPlainText(props["구역"]?.rich_text),
    memo: extractPlainText(props["메모"]?.rich_text),
    createdTime: page.created_time || "",
  };
}

/**
 * Maps a Notion 텃밭 일지 page to normalized log DTO.
 */
export function mapFarmLogPage(page) {
  const props = page?.properties || {};
  const date = typeof props["날짜"]?.date?.start === "string"
    ? props["날짜"].date.start.slice(0, 10)
    : "";
  const cropIds = Array.isArray(props["작물"]?.relation)
    ? props["작물"].relation.map((r) => r?.id).filter(Boolean)
    : [];
  const actions = Array.isArray(props["작업"]?.multi_select)
    ? props["작업"].multi_select
        .map((opt) => sanitizeText(opt?.name, 20))
        .filter((name) => ALLOWED_FARM_ACTIONS.includes(name))
    : [];

  return {
    id: page.id,
    title: extractPlainText(props["제목"]?.title),
    date,
    cropIds,
    actions,
    memo: extractPlainText(props["메모"]?.rich_text),
    photoKey: extractPlainText(props["사진 경로"]?.rich_text),
    aiDiagnosis: extractPlainText(props["AI 진단"]?.rich_text),
    familyNote: extractPlainText(props["가족 한마디"]?.rich_text),
    createdTime: page.created_time || "",
  };
}

/**
 * Reads farming region & coordinates directly from 운영 설정 Notion DB without altering /api/config shape.
 */
export async function fetchFarmLocation(env, fetchImpl = fetch) {
  const configDbId = normalizeId(env?.NOTION_CONFIG_DB_ID);
  if (!env?.NOTION_TOKEN || !configDbId) {
    return { regionLabel: "", lat: null, lon: null };
  }
  try {
    const data = await callNotion(
      env,
      `/databases/${configDbId}/query`,
      {
        method: "POST",
        body: {
          page_size: 10,
          sorts: [{ timestamp: "created_time", direction: "ascending" }],
        },
      },
      fetchImpl
    );
    const activeRows = (data.results || []).filter((p) => !p.archived && !p.in_trash);
    const preferred =
      activeRows.find((p) => extractPlainText(p?.properties?.["설정 이름"]?.title) === "기본 설정") ||
      activeRows[0];
    const props = preferred?.properties || {};
    const regionLabel = extractPlainText(props["[농사] 지역"]?.rich_text);
    const latRaw = props["[농사] 위도"]?.number;
    const lonRaw = props["[농사] 경도"]?.number;
    const lat = typeof latRaw === "number" && Number.isFinite(latRaw) ? latRaw : null;
    const lon = typeof lonRaw === "number" && Number.isFinite(lonRaw) ? lonRaw : null;
    return { regionLabel, lat, lon };
  } catch {
    return { regionLabel: "", lat: null, lon: null };
  }
}

async function fetchAllFarmCrops(env, cropsDbId, fetchImpl) {
  const crops = [];
  let startCursor = undefined;

  for (let loop = 0; loop < MAX_PAGINATION_LOOPS; loop += 1) {
    const body = {
      page_size: 100,
      sorts: [{ timestamp: "created_time", direction: "ascending" }],
    };
    if (startCursor) body.start_cursor = startCursor;

    const data = await callNotion(env, `/databases/${cropsDbId}/query`, { method: "POST", body }, fetchImpl);
    for (const page of data.results || []) {
      if (page.archived || page.in_trash) continue;
      const mapped = mapFarmCropPage(page);
      if (!mapped.name) continue;
      crops.push(mapped);
    }

    if (!data.has_more || !data.next_cursor) break;
    startCursor = data.next_cursor;
  }

  crops.sort((a, b) => {
    const rankA = CROP_STATUS_ORDER.get(a.status) ?? 9;
    const rankB = CROP_STATUS_ORDER.get(b.status) ?? 9;
    if (rankA !== rankB) return rankA - rankB;
    return 0;
  });

  return crops;
}

async function fetchFarmLogsPage(env, logsDbId, cursor, fetchImpl) {
  const body = {
    page_size: 20,
    sorts: [
      { property: "날짜", direction: "descending" },
      { timestamp: "created_time", direction: "descending" },
    ],
  };
  if (cursor) {
    body.start_cursor = cursor;
  }

  const data = await callNotion(env, `/databases/${logsDbId}/query`, { method: "POST", body }, fetchImpl);
  const logs = [];
  for (const page of data.results || []) {
    if (page.archived || page.in_trash) continue;
    logs.push(mapFarmLogPage(page));
  }
  return {
    logs,
    nextCursor: data.has_more && data.next_cursor ? data.next_cursor : null,
  };
}

async function fetchOwnedFarmPage(env, pageId, expectedDbId, notFoundMessage, fetchImpl) {
  if (!isValidPageId(pageId)) {
    throw new ValidationError(400, "올바르지 않은 항목 ID입니다.");
  }
  let page;
  try {
    page = await callNotion(env, `/pages/${encodeURIComponent(pageId)}`, { method: "GET" }, fetchImpl);
  } catch (err) {
    if (err.upstreamStatus === 404) {
      throw new ValidationError(404, notFoundMessage);
    }
    throw err;
  }

  const pageDbId = page?.parent?.type === "database_id" ? normalizeId(page.parent.database_id) : "";
  if (!pageDbId || pageDbId !== expectedDbId || page.archived || page.in_trash) {
    throw new ValidationError(403, "접근할 수 없는 항목입니다.");
  }
  return page;
}

/**
 * Formats auto-generated Notion log title: "MM/DD 작물 작업".
 */
export function buildFarmLogTitle(dateYmd, cropNames, actions) {
  const [, mm = "01", dd = "01"] = String(dateYmd || "").split("-");
  const cleanNames = Array.isArray(cropNames) ? cropNames.map((n) => sanitizeText(n, 30)).filter(Boolean) : [];
  const cropLabel =
    cleanNames.length === 0
      ? "텃밭 전체"
      : cleanNames.length === 1
        ? cleanNames[0]
        : `${cleanNames[0]} 외 ${cleanNames.length - 1}`;
  const cleanActions = Array.isArray(actions) ? actions.filter((a) => ALLOWED_FARM_ACTIONS.includes(a)) : [];
  const actionLabel = cleanActions.length > 0 ? cleanActions.join("·") : "메모";
  return `${mm}/${dd} ${cropLabel} ${actionLabel}`;
}

/**
 * GET /api/farming/bootstrap
 */
export async function handleFarmingBootstrap(env, url, fetchImpl = fetch) {
  const { cropsDbId, logsDbId } = requireFarmDbs(env);
  const cursor = sanitizeText(url.searchParams.get("cursor"), 120);
  const photoUpload = hasPhotoBucket(env);

  const [location, crops, logsPage] = await Promise.all([
    fetchFarmLocation(env, fetchImpl),
    fetchAllFarmCrops(env, cropsDbId, fetchImpl),
    fetchFarmLogsPage(env, logsDbId, cursor, fetchImpl),
  ]);

  const weather = await getFarmingWeather(env, location, fetchImpl);

  return {
    capabilities: { photoUpload },
    regionLabel: location.regionLabel,
    weather,
    crops,
    logs: logsPage.logs,
    nextCursor: logsPage.nextCursor,
  };
}

/**
 * POST /api/farming/logs
 */
export async function handleCreateFarmLog(env, body, fetchImpl = fetch) {
  const { cropsDbId, logsDbId } = requireFarmDbs(env);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }

  let date = getKstDateString();
  if (body.date !== undefined && body.date !== null && String(body.date).trim() !== "") {
    if (!isValidYmd(body.date)) {
      throw new ValidationError(400, "날짜 형식을 확인해 주세요.");
    }
    date = String(body.date).trim();
  }

  const rawCropIds = Array.isArray(body.cropIds) ? body.cropIds : [];
  const cropIds = [];
  const seenCrops = new Set();
  for (const id of rawCropIds) {
    if (!isValidPageId(id)) {
      throw new ValidationError(400, "선택한 작물 정보가 올바르지 않아요.");
    }
    const cleanId = String(id).trim();
    const norm = normalizeId(cleanId);
    if (!seenCrops.has(norm)) {
      seenCrops.add(norm);
      cropIds.push(cleanId);
    }
  }

  const rawActions = Array.isArray(body.actions) ? body.actions : [];
  const actions = [];
  for (const act of rawActions) {
    const clean = sanitizeText(act, 20);
    if (ALLOWED_FARM_ACTIONS.includes(clean) && !actions.includes(clean)) {
      actions.push(clean);
    }
  }
  if (actions.length === 0) {
    actions.push("메모");
  }

  const memo = sanitizeText(body.memo, 1500);
  const aiDiagnosis = sanitizeText(body.aiDiagnosis, 1500);
  const photoKey = sanitizeText(body.photoKey, 200);
  if (photoKey && !PHOTO_KEY_REGEX.test(photoKey)) {
    throw new ValidationError(400, "사진 경로 형식이 올바르지 않아요.");
  }

  if (!memo && !photoKey && !aiDiagnosis && actions.length === 1 && actions[0] === "메모") {
    throw new ValidationError(400, "기록할 작업이나 메모, 사진 중 하나를 넣어 주세요.");
  }

  let cropNames = Array.isArray(body.cropNames)
    ? body.cropNames.map((n) => sanitizeText(n, 30)).filter(Boolean)
    : [];
  if (cropIds.length > 0 && cropNames.length === 0) {
    try {
      const crops = await fetchAllFarmCrops(env, cropsDbId, fetchImpl);
      const nameByNormId = new Map(crops.map((c) => [normalizeId(c.id), c.name]));
      cropNames = cropIds.map((id) => nameByNormId.get(normalizeId(id))).filter(Boolean);
    } catch {
      cropNames = [];
    }
  }

  const title = sanitizeText(body.title, 120) || buildFarmLogTitle(date, cropNames, actions);

  const created = await callNotion(
    env,
    "/pages",
    {
      method: "POST",
      body: {
        parent: { database_id: logsDbId },
        properties: {
          "제목": { title: [{ text: { content: title } }] },
          "날짜": { date: { start: date } },
          "작물": { relation: cropIds.map((id) => ({ id })) },
          "작업": { multi_select: actions.map((name) => ({ name })) },
          "메모": richTextProp(memo, 1500),
          "사진 경로": richTextProp(photoKey, 200),
          "AI 진단": richTextProp(aiDiagnosis, 1500),
        },
      },
    },
    fetchImpl
  );

  return {
    status: 201,
    data: {
      ok: true,
      log: mapFarmLogPage(created),
    },
  };
}

/**
 * DELETE /api/farming/logs/:id (archives Notion page)
 */
export async function handleDeleteFarmLog(env, pageId, fetchImpl = fetch) {
  const { logsDbId } = requireFarmDbs(env);
  await fetchOwnedFarmPage(env, pageId, logsDbId, "일지를 찾을 수 없어요.", fetchImpl);
  await callNotion(
    env,
    `/pages/${encodeURIComponent(pageId)}`,
    { method: "PATCH", body: { archived: true } },
    fetchImpl
  );
  return { ok: true, id: pageId };
}

/**
 * POST /api/farming/crops
 */
export async function handleCreateFarmCrop(env, body, fetchImpl = fetch) {
  const cropsDbId = requireCropsDb(env);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }

  const name = sanitizeText(body.name, 80);
  if (!name) {
    throw new ValidationError(400, "작물 이름을 입력해 주세요.");
  }
  const statusRaw = sanitizeText(body.status, 20) || "재배중";
  if (!ALLOWED_CROP_STATUSES.includes(statusRaw)) {
    throw new ValidationError(400, "작물 상태를 다시 확인해 주세요.");
  }

  let plantedDate = "";
  if (body.plantedDate !== undefined && body.plantedDate !== null && String(body.plantedDate).trim() !== "") {
    if (!isValidYmd(body.plantedDate)) {
      throw new ValidationError(400, "심은 날 형식을 확인해 주세요.");
    }
    plantedDate = String(body.plantedDate).trim();
  }

  const zone = sanitizeText(body.zone, 80);
  const memo = sanitizeText(body.memo, 400);

  const properties = {
    "작물명": { title: [{ text: { content: name } }] },
    "상태": { select: { name: statusRaw } },
    "구역": richTextProp(zone, 80),
    "메모": richTextProp(memo, 400),
  };
  if (plantedDate) {
    properties["심은 날"] = { date: { start: plantedDate } };
  }

  const created = await callNotion(
    env,
    "/pages",
    {
      method: "POST",
      body: {
        parent: { database_id: cropsDbId },
        properties,
      },
    },
    fetchImpl
  );

  return {
    status: 201,
    data: {
      ok: true,
      crop: mapFarmCropPage(created),
    },
  };
}

/**
 * PATCH /api/farming/crops/:id
 */
export async function handlePatchFarmCrop(env, pageId, body, fetchImpl = fetch) {
  const cropsDbId = requireCropsDb(env);
  await fetchOwnedFarmPage(env, pageId, cropsDbId, "작물을 찾을 수 없어요.", fetchImpl);

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }

  const allowedKeys = new Set(["name", "status", "plantedDate", "zone", "memo"]);
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      throw new ValidationError(400, "수정할 수 없는 항목이 들어 있어요.");
    }
  }

  const properties = {};
  if (Object.hasOwn(body, "name")) {
    const cleanName = sanitizeText(body.name, 80);
    if (!cleanName) throw new ValidationError(400, "작물 이름을 입력해 주세요.");
    properties["작물명"] = { title: [{ text: { content: cleanName } }] };
  }
  if (Object.hasOwn(body, "status")) {
    const status = sanitizeText(body.status, 20);
    if (!ALLOWED_CROP_STATUSES.includes(status)) {
      throw new ValidationError(400, "작물 상태는 재배중, 휴식, 완료 중 하나여야 해요.");
    }
    properties["상태"] = { select: { name: status } };
  }
  if (Object.hasOwn(body, "plantedDate")) {
    const rawDate = body.plantedDate === null ? "" : String(body.plantedDate).trim();
    if (!rawDate) {
      properties["심은 날"] = { date: null };
    } else if (!isValidYmd(rawDate)) {
      throw new ValidationError(400, "심은 날 형식을 확인해 주세요.");
    } else {
      properties["심은 날"] = { date: { start: rawDate } };
    }
  }
  if (Object.hasOwn(body, "zone")) {
    properties["구역"] = richTextProp(body.zone, 80);
  }
  if (Object.hasOwn(body, "memo")) {
    properties["메모"] = richTextProp(body.memo, 400);
  }

  if (Object.keys(properties).length === 0) {
    throw new ValidationError(400, "변경할 내용을 입력해 주세요.");
  }

  const patched = await callNotion(
    env,
    `/pages/${encodeURIComponent(pageId)}`,
    { method: "PATCH", body: { properties } },
    fetchImpl
  );

  return {
    ok: true,
    crop: mapFarmCropPage(patched),
  };
}

function decodeBase64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * POST /api/farming/photo
 */
export async function handleUploadFarmPhoto(env, body) {
  if (!hasPhotoBucket(env)) {
    throw new ValidationError(503, "사진 저장소가 아직 준비되지 않았어요.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }

  const image = parseImagePayload(body.imageBase64, body.mimeType);
  if (!image) {
    throw new ValidationError(400, "올릴 사진을 골라 주세요.");
  }

  const ext = MIME_TO_EXT.get(image.mimeType) || "jpg";
  const [yyyy, mm] = getKstDateString().split("-");
  const photoKey = `farming/${yyyy}/${mm}/${crypto.randomUUID()}.${ext}`;
  const bytes = decodeBase64ToUint8Array(image.data);

  await env.FARM_PHOTOS.put(photoKey, bytes, {
    httpMetadata: { contentType: image.mimeType },
  });

  return {
    status: 201,
    data: { ok: true, photoKey },
  };
}

/**
 * GET /api/farming/photo/:key
 */
export async function handleGetFarmPhoto(env, rawKey, origin) {
  const key = String(rawKey || "").replace(/^\/+/, "").trim();
  if (!PHOTO_KEY_REGEX.test(key)) {
    throw new ValidationError(400, "올바르지 않은 사진 경로예요.");
  }
  if (!hasPhotoBucket(env)) {
    throw new ValidationError(503, "사진 저장소가 아직 준비되지 않았어요.");
  }

  const obj = await env.FARM_PHOTOS.get(key);
  if (!obj) {
    throw new ValidationError(404, "사진을 찾을 수 없어요.");
  }

  const ext = key.split(".").pop()?.toLowerCase() || "jpg";
  const contentType = obj.httpMetadata?.contentType || EXT_TO_MIME.get(ext) || "image/jpeg";

  return new Response(obj.body, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=86400",
      ...buildCorsHeaders(origin, env),
    },
  });
}
