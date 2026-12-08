import { MAX_TEXT_LENGTH, invokeGeminiStructured, parseImagePayload } from "./analyzer.js";
import { ValidationError } from "./notion.js";
import { getKstDateString, sanitizeText } from "./security.js";

const ALLOWED_FARM_ACTIONS = ["물주기", "거름·약", "수확", "손질", "메모"];

const PARSE_SYSTEM_INSTRUCTION = [
  "당신은 한국인 어머님의 텃밭 기록을 정리해 주는 다정한 도우미입니다.",
  "어머님이 말씀하거나 적어 주신 짧은 문장을 보고, 아래 기준에 맞춰 분류해 주세요.",
  "규칙:",
  "1) cropIds에는 전달된 작물 목록 중 문장에 언급된 작물의 id만 넣으세요. 특정 작물이 언급되지 않았거나 텃밭 전체 이야기면 빈 배열([])로 두세요.",
  `2) actions에는 반드시 다음 중에서만 고르세요: ${ALLOWED_FARM_ACTIONS.join(", ")}.`,
  "   - 물 줬으면 '물주기', 비료/퇴비/영양제/약 쳤으면 '거름·약', 땄으면 '수확', 순/풀/가지/지지대 정리면 '손질', 관찰·계획·기타는 '메모'.",
  "   - 해당되는 작업이 애매하면 ['메모']를 넣으세요.",
  "3) cleanedMemo에는 말버릇이나 중복만 다듬고 핵심 내용(양, 상태, 느낌)을 읽기 쉬운 한국어 1~2문장으로 정리하세요.",
].join("\n");

const PARSE_SCHEMA = {
  type: "object",
  properties: {
    cropIds: { type: "array", items: { type: "string" } },
    actions: { type: "array", items: { type: "string", enum: ALLOWED_FARM_ACTIONS } },
    cleanedMemo: { type: "string" },
  },
  required: ["cropIds", "actions", "cleanedMemo"],
};

const DIAGNOSE_SYSTEM_INSTRUCTION = [
  "당신은 한국인 어르신(어머님)의 텃밭 작물 사진을 살피는 다정한 농사 도우미입니다.",
  "규칙:",
  "1) 쉬운 한국어 존댓말(~해요체)로 말하고, 어려운 농약·병해충 용어는 쉽게 풀어 주세요.",
  "2) summary는 사진에서 보이는 잎·열매 상태를 1~2문장으로 요약하세요.",
  "3) cause는 가장 가능성 높은 원인(물 부족/과습, 햇빛, 진딧물·병해 등)을 1~2문장으로 조심스럽게 안내하세요.",
  "4) actions는 오늘·이번 주에 해볼 수 있는 안전한 대처 방법 최대 3가지를 짧은 배열로 적어 주세요.",
  "5) 불확실한 경우 단정 짓지 말고 '가까운 농약사나 농업기술센터에 사진을 보여 주시면 더 정확해요' 같은 안내를 덧붙이세요.",
].join("\n");

const DIAGNOSE_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    cause: { type: "string" },
    actions: { type: "array", items: { type: "string" } },
  },
  required: ["summary", "cause", "actions"],
};

const GUIDE_SYSTEM_INSTRUCTION = [
  "당신은 한국인 어머님의 텃밭 작물 관리를 돕는 다정한 농사 선생님입니다.",
  "규칙:",
  "1) 전달된 작물명, 지역, 월(계절)에 맞는 핵심 관리 요령을 정확히 3줄 배열(lines)로만 알려 주세요.",
  "2) 각 줄은 65자 이내의 다정한 존댓말(~해요체)로, 물주기·거름/손질·날씨/병해충 주의 중 핵심만 담으세요.",
].join("\n");

const GUIDE_SCHEMA = {
  type: "object",
  properties: {
    lines: { type: "array", items: { type: "string" } },
  },
  required: ["lines"],
};

function requireLlmKey(env) {
  if (!env?.LLM_API_KEY) {
    throw new ValidationError(503, "AI 도우미 기능이 아직 준비되지 않았어요.");
  }
}

/**
 * POST /api/farming/ai/parse
 */
export async function handleFarmAiParse(env, body, fetchImpl = fetch) {
  requireLlmKey(env);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }

  const text = sanitizeText(body.text, MAX_TEXT_LENGTH);
  if (!text) {
    throw new ValidationError(400, "분류할 기록 내용을 입력해 주세요.");
  }

  const crops = Array.isArray(body.crops)
    ? body.crops
        .filter((c) => c && typeof c.id === "string" && typeof c.name === "string")
        .slice(0, 40)
        .map((c) => ({ id: sanitizeText(c.id, 60), name: sanitizeText(c.name, 60) }))
    : [];

  const allowedIds = new Set(crops.map((c) => c.id));
  const cropListText = crops.length > 0
    ? crops.map((c) => `- ${c.name} (id: ${c.id})`).join("\n")
    : "(등록된 작물 없음)";

  const prompt = [
    "등록된 작물 목록:",
    cropListText,
    "",
    "어머님이 입력한 기록:",
    text,
  ].join("\n");

  const { parsed } = await invokeGeminiStructured(
    env,
    {
      systemInstruction: PARSE_SYSTEM_INSTRUCTION,
      inputBlocks: [{ type: "text", text: prompt }],
      schema: PARSE_SCHEMA,
      thinkingLevel: "low",
    },
    fetchImpl
  );

  const cropIds = (Array.isArray(parsed?.cropIds) ? parsed.cropIds : [])
    .map((id) => sanitizeText(id, 60))
    .filter((id) => allowedIds.has(id));
  const actions = (Array.isArray(parsed?.actions) ? parsed.actions : [])
    .map((a) => sanitizeText(a, 20))
    .filter((a) => ALLOWED_FARM_ACTIONS.includes(a));
  const cleanedMemo = sanitizeText(parsed?.cleanedMemo, 1200) || text;

  return {
    cropIds: Array.from(new Set(cropIds)),
    actions: actions.length > 0 ? Array.from(new Set(actions)) : ["메모"],
    cleanedMemo,
  };
}

/**
 * POST /api/farming/ai/diagnose
 */
export async function handleFarmAiDiagnose(env, body, fetchImpl = fetch) {
  requireLlmKey(env);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }

  const image = parseImagePayload(body.imageBase64, body.mimeType);
  if (!image) {
    throw new ValidationError(400, "진단할 작물 사진을 먼저 올려 주세요.");
  }
  const cropName = sanitizeText(body.cropName, 80);

  const prompt = cropName
    ? `어머님이 기르시는 '${cropName}' 사진입니다. 상태를 살피고 원인 및 쉬운 대처법을 알려 주세요.`
    : "어머님이 보내주신 텃밭 작물 사진입니다. 상태를 살피고 원인 및 쉬운 대처법을 알려 주세요.";

  const { parsed } = await invokeGeminiStructured(
    env,
    {
      systemInstruction: DIAGNOSE_SYSTEM_INSTRUCTION,
      inputBlocks: [
        { type: "text", text: prompt },
        { type: "image", data: image.data, mime_type: image.mimeType },
      ],
      schema: DIAGNOSE_SCHEMA,
      thinkingLevel: "low",
    },
    fetchImpl
  );

  const summary = sanitizeText(parsed?.summary, 300) || "사진 속 작물 상태를 살펴보았어요.";
  const cause = sanitizeText(parsed?.cause, 350) || "잎이나 주변 흙 상태를 조금 더 가까이 찍어 보시면 정확해져요.";
  const actions = (Array.isArray(parsed?.actions) ? parsed.actions : [])
    .map((a) => sanitizeText(a, 200))
    .filter(Boolean)
    .slice(0, 3);

  return {
    summary,
    cause,
    actions: actions.length > 0 ? actions : ["아침에 흙 마름을 확인하고 햇빛·바람 통풍을 살펴 주세요."],
  };
}

/**
 * POST /api/farming/ai/guide
 */
export async function handleFarmAiGuide(env, body, fetchImpl = fetch) {
  requireLlmKey(env);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError(400, "요청 형식이 올바르지 않아요.");
  }

  const cropName = sanitizeText(body.cropName, 80);
  if (!cropName) {
    throw new ValidationError(400, "작물 이름이 필요해요.");
  }
  const regionLabel = sanitizeText(body.regionLabel, 60);
  const currentMonth = Number.parseInt(getKstDateString().split("-")[1], 10) || 1;
  const parsedMonth = Number.parseInt(String(body.month || currentMonth), 10);
  const month = Number.isFinite(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12 ? parsedMonth : currentMonth;

  const prompt = [
    `작물: ${cropName}`,
    regionLabel ? `지역: ${regionLabel}` : "지역: 한국 일반 노지·텃밭",
    `시기: ${month}월`,
    "이 달에 어머님이 꼭 챙기시면 좋은 핵심 관리 포인트 3줄을 알려 주세요.",
  ].join("\n");

  const { parsed } = await invokeGeminiStructured(
    env,
    {
      systemInstruction: GUIDE_SYSTEM_INSTRUCTION,
      inputBlocks: [{ type: "text", text: prompt }],
      schema: GUIDE_SCHEMA,
      thinkingLevel: "low",
    },
    fetchImpl
  );

  const lines = (Array.isArray(parsed?.lines) ? parsed.lines : [])
    .map((line) => sanitizeText(line, 160))
    .filter(Boolean)
    .slice(0, 3);

  return {
    cropName,
    regionLabel,
    month,
    lines: lines.length > 0
      ? lines
      : [
          `${month}월에는 아침 기온과 흙 마름을 보고 물을 맞춰 주세요.`,
          "시든 잎이나 겹치는 줄기를 가볍게 정리해 바람이 통하게 해 주세요.",
          "갑작스러운 추위나 비 소식이 있으면 덮개를 미리 확인해 주세요.",
        ],
  };
}
