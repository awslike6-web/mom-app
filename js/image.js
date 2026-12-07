import { CONFIG } from "./config.js";

/**
 * Computes aspect-preserving target dimensions capped at maxEdge (no upscaling).
 */
export function computeTargetSize(width, height, maxEdge = CONFIG.IMAGE.MAX_EDGE) {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const limit = Math.max(1, Math.round(Number(maxEdge) || CONFIG.IMAGE.MAX_EDGE));
  const longest = Math.max(w, h);
  if (longest <= limit) {
    return { width: w, height: h };
  }
  const scale = limit / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

/**
 * Splits a data:URL into { mimeType, base64 } or returns null if invalid.
 */
export function splitDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
  if (!match) return null;
  return {
    mimeType: match[1].toLowerCase(),
    base64: match[2],
  };
}

function makeUserError(userMessage) {
  const err = new Error(userMessage);
  err.userMessage = userMessage;
  return err;
}

async function decodeImageSource(file) {
  if (typeof globalThis.createImageBitmap === "function") {
    try {
      const bitmap = await globalThis.createImageBitmap(file, { imageOrientation: "from-image" });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close?.(),
      };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  const URLApi = globalThis.URL;
  const ImageCtor = globalThis.Image;
  if (!URLApi?.createObjectURL || !ImageCtor) {
    throw makeUserError("이 사진은 열 수 없어요. 화면 캡처 사진으로 다시 해 주세요.");
  }

  const objectUrl = URLApi.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new ImageCtor();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("decode_failed"));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URLApi.revokeObjectURL(objectUrl),
    };
  } catch {
    URLApi.revokeObjectURL(objectUrl);
    throw makeUserError("이 사진은 열 수 없어요. 화면 캡처 사진으로 다시 해 주세요.");
  }
}

function renderJpegDataUrl(decoded, maxEdge, quality) {
  const doc = globalThis.document;
  if (!doc) throw makeUserError("사진을 처리할 수 없는 화면이에요.");

  const { width, height } = computeTargetSize(decoded.width, decoded.height, maxEdge);
  const canvas = doc.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw makeUserError("사진을 처리할 수 없는 화면이에요.");

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(decoded.source, 0, 0, width, height);

  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  const parts = splitDataUrl(dataUrl);
  if (!parts) throw makeUserError("사진 변환에 실패했어요. 다시 골라 주세요.");
  return { dataUrl, base64: parts.base64, mimeType: "image/jpeg", width, height };
}

/**
 * Validates, normalizes orientation, and compresses an image File to JPEG base64.
 */
export async function compressImageFile(file, opts = CONFIG.IMAGE) {
  if (!file || !String(file.type || "").startsWith("image/")) {
    throw makeUserError("사진 파일만 고를 수 있어요.");
  }
  if (file.size > opts.MAX_INPUT_BYTES) {
    throw makeUserError("사진이 너무 커요. 다른 사진을 골라 주세요.");
  }

  const decoded = await decodeImageSource(file);
  try {
    let result = renderJpegDataUrl(decoded, opts.MAX_EDGE, opts.QUALITY);
    if (result.base64.length > opts.MAX_OUTPUT_BASE64) {
      result = renderJpegDataUrl(decoded, opts.RETRY_MAX_EDGE, opts.RETRY_QUALITY);
    }
    if (result.base64.length > opts.MAX_OUTPUT_BASE64) {
      throw makeUserError("사진 용량이 커서 보낼 수 없어요. 글자 부분만 잘라서 올려 주세요.");
    }
    return {
      base64: result.base64,
      mimeType: result.mimeType,
      previewUrl: result.dataUrl,
      width: result.width,
      height: result.height,
    };
  } finally {
    decoded.cleanup();
  }
}
