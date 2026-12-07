import { ALLOWED_UNITS, ValidationError, normalizeUnit } from "./notion.js";
import { sanitizeText } from "./security.js";

export const GEMINI_INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1/interactions";
export const GEMINI_API_REVISION = "2026-05-20";
export const DEFAULT_LLM_MODEL = "gemini-4-hydrogen";
export const DEFAULT_FALLBACK_MODEL = "gemini-3.5-flash-lite";
export const MAX_TEXT_LENGTH = 8000;
export const MAX_BASE64_LENGTH = 2_800_000;
export const MAX_EXTRACTED_ITEMS = 5;

const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const RETRYABLE_UPSTREAM_STATUSES = new Set([404, 429, 500, 503]);

const SYSTEM_INSTRUCTION = [
  "당신은 한국인 어머님을 돕는 다정하고 명쾌한 영어 학습 도우미입니다.",
  "사용자가 붙여넣은 텍스트나 캡처 이미지에서 실생활에 유용한 영어 표현·문장·단어를 최대 5개 추출하세요.",
  "규칙:",
  "1) term에는 핵심 영어 표현(단어/구/짧은 문장)만 적습니다.",
  "2) meaning은 어머님이 한눈에 이해할 수 있는 쉬운 한국어 뜻(1문장)으로 적습니다.",
  "3) nuance는 언제·어떻게 쓰면 자연스러운지 다정한 존댓말로 짧게 설명합니다.",
  "4) example은 1문장의 자연스러운 영어 예문으로 적되, 절대로 [대괄호] 빈칸 표기를 넣지 마세요.",
  "5) exampleKo는 example의 자연스러운 한국어 해석입니다.",
  `6) unit은 반드시 다음 중 하나만 고르세요: ${ALLOWED_UNITS.join(", ")} (이미지 캡처면 '캡처 분석' 우선).`,
  "7) 추출할 유효한 영어 표현이 전혀 없으면 items를 빈 배열로 반환하세요.",
].join("\n");

const ANALYSIS_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          term: { type: "string" },
          meaning: { type: "string" },
          nuance: { type: "string" },
          example: { type: "string" },
          exampleKo: { type: "string" },
          unit: { type: "string", enum: ALLOWED_UNITS },
          source: { type: "string" },
        },
        required: ["term", "meaning", "example", "exampleKo", "unit"],
      },
    },
  },
  required: ["items"],
};

export function parseImagePayload(rawBase64, rawMimeType) {
  let cleanBase64 = typeof rawBase64 === "string" ? rawBase64.trim() : "";
  let mimeType = typeof rawMimeType === "string" ? rawMimeType.trim().toLowerCase() : "";

  const dataUrlMatch = cleanBase64.match(/^data:([^;]+);base64,(.+)$/i);
  if (dataUrlMatch) {
    if (!mimeType) mimeType = dataUrlMatch[1].toLowerCase();
    cleanBase64 = dataUrlMatch[2].trim();
  }

  if (!cleanBase64) return null;

  cleanBase64 = cleanBase64.replace(/\s+/g, "");
  if (cleanBase64.length > MAX_BASE64_LENGTH) {
    throw new ValidationError(400, "Image payload is too large");
  }
  if (!/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
    throw new ValidationError(400, "Invalid base64 image encoding");
  }

  const resolvedMime = mimeType || "image/jpeg";
  if (!ALLOWED_MIME_TYPES.has(resolvedMime)) {
    throw new ValidationError(400, "Unsupported image MIME type");
  }

  return { data: cleanBase64, mimeType: resolvedMime };
}

function extractModelOutputText(data) {
  if (Array.isArray(data?.steps)) {
    const outputs = [];
    for (let i = data.steps.length - 1; i >= 0; i -= 1) {
      const step = data.steps[i];
      if (step?.type !== "model_output") {
        if (outputs.length > 0) break;
        continue;
      }
      const textParts = Array.isArray(step.content)
        ? step.content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text)
        : [];
      if (textParts.length > 0) {
        outputs.unshift(textParts.join(""));
      }
    }
    if (outputs.length > 0) {
      return outputs.join("").trim();
    }
  }
  if (typeof data?.output_text === "string") {
    return data.output_text.trim();
  }
  return "";
}

function parseJsonResponseText(rawText) {
  const cleaned = String(rawText || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

async function callGeminiInteractions(env, model, { systemInstruction, inputBlocks, schema, thinkingLevel = "low" }, fetchImpl) {
  const res = await fetchImpl(GEMINI_INTERACTIONS_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": env.LLM_API_KEY,
      "Api-Revision": GEMINI_API_REVISION,
    },
    body: JSON.stringify({
      model,
      store: false,
      system_instruction: systemInstruction,
      input: inputBlocks,
      generation_config: {
        thinking_level: thinkingLevel,
      },
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema,
      },
    }),
  });

  if (!res.ok) {
    const err = new Error("UPSTREAM_ERROR");
    err.upstreamStatus = res.status;
    throw err;
  }
  return res.json();
}

/**
 * Calls Gemini Interactions API with structured JSON output and automatic fallback model retry.
 */
export async function invokeGeminiStructured(
  env,
  { systemInstruction, inputBlocks, schema, thinkingLevel = "low" },
  fetchImpl = fetch
) {
  const primaryModel = sanitizeText(env.LLM_MODEL, 80) || DEFAULT_LLM_MODEL;
  const fallbackModel = sanitizeText(env.LLM_FALLBACK_MODEL, 80) || DEFAULT_FALLBACK_MODEL;

  let modelUsed = primaryModel;
  let data;
  try {
    data = await callGeminiInteractions(
      env,
      primaryModel,
      { systemInstruction, inputBlocks, schema, thinkingLevel },
      fetchImpl
    );
  } catch (err) {
    if (RETRYABLE_UPSTREAM_STATUSES.has(err.upstreamStatus) && fallbackModel && fallbackModel !== primaryModel) {
      modelUsed = fallbackModel;
      data = await callGeminiInteractions(
        env,
        fallbackModel,
        { systemInstruction, inputBlocks, schema, thinkingLevel },
        fetchImpl
      );
    } else {
      throw err;
    }
  }

  const rawText = extractModelOutputText(data);
  if (!rawText) {
    throw new Error("EMPTY_MODEL_OUTPUT");
  }

  const parsed = parseJsonResponseText(rawText);
  return { parsed, rawText, modelUsed };
}

/**
 * Analyzes user text and/or compressed image capture via Gemini Interactions API.
 */
export async function analyzeCaptureInput(env, payload, fetchImpl = fetch) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ValidationError(400, "Invalid request payload");
  }

  const text = sanitizeText(payload.text, MAX_TEXT_LENGTH);
  const image = parseImagePayload(payload.imageBase64, payload.mimeType);

  if (!text && !image) {
    throw new ValidationError(400, "Either text or imageBase64 is required");
  }

  const inputBlocks = [];
  const promptText = text
    ? `다음 내용에서 복습할 영어 표현을 추출해 주세요:\n\n${text}`
    : "이 이미지에서 어머님이 복습하면 좋을 영어 표현을 추출해 주세요.";
  inputBlocks.push({ type: "text", text: promptText });

  if (image) {
    inputBlocks.push({
      type: "image",
      data: image.data,
      mime_type: image.mimeType,
    });
  }

  const { parsed, modelUsed } = await invokeGeminiStructured(
    env,
    {
      systemInstruction: SYSTEM_INSTRUCTION,
      inputBlocks,
      schema: ANALYSIS_SCHEMA,
      thinkingLevel: "low",
    },
    fetchImpl
  );
  const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
  const defaultUnit = image ? "캡처 분석" : "제미나이 회화";
  const defaultSource = image ? "화면 캡처" : "텍스트 복붙";

  const items = [];
  const seen = new Set();
  for (const entry of rawItems) {
    if (items.length >= MAX_EXTRACTED_ITEMS) break;
    if (!entry || typeof entry !== "object") continue;

    const term = sanitizeText(entry.term, 300);
    const meaning = sanitizeText(entry.meaning, 600);
    if (!term || !meaning) continue;

    const norm = term.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);

    items.push({
      term,
      meaning,
      nuance: sanitizeText(entry.nuance, 1200),
      example: sanitizeText(entry.example, 1200),
      exampleKo: sanitizeText(entry.exampleKo, 1200),
      unit: normalizeUnit(entry.unit, defaultUnit),
      source: sanitizeText(entry.source, 200) || defaultSource,
    });
  }

  return { items, modelUsed };
}
