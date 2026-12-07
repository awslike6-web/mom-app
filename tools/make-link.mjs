import { KEY_PATTERN, normalizeApiBase, parseOnboardingLink } from "../js/onboarding.js";

const [, , pagesUrlRaw, familyKeyRaw, apiBaseRaw] = process.argv;

if (!pagesUrlRaw || !familyKeyRaw || !apiBaseRaw) {
  console.error("사용법: node tools/make-link.mjs <Pages주소> <가족키> <워커주소>");
  process.exit(1);
}

let pagesUrl;
try {
  const parsed = new URL(pagesUrlRaw.trim());
  const isLocal = parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  if (parsed.protocol !== "https:" && !isLocal) {
    throw new Error("invalid protocol");
  }
  parsed.hash = "";
  parsed.search = "";
  if (!parsed.pathname.endsWith("/")) {
    parsed.pathname += "/";
  }
  pagesUrl = parsed.toString();
} catch {
  console.error("Pages 주소가 올바르지 않아요. https:// 로 시작하는 주소를 입력해 주세요.");
  process.exit(1);
}

const familyKey = familyKeyRaw.trim();
if (!KEY_PATTERN.test(familyKey)) {
  console.error("가족 키 형식이 올바르지 않아요. 영문/숫자/._~- 조합으로 8~128자여야 해요.");
  process.exit(1);
}

const apiBase = normalizeApiBase(apiBaseRaw);
if (!apiBase) {
  console.error("워커 주소가 올바르지 않아요. https:// 로 시작하는 origin 주소를 입력해 주세요.");
  process.exit(1);
}

const link = `${pagesUrl}#key=${encodeURIComponent(familyKey)}&api=${encodeURIComponent(apiBase)}`;
const check = parseOnboardingLink(link);
if (!check || check.key !== familyKey || check.api !== apiBase) {
  console.error("생성한 링크 검증에 실패했어요. 입력값을 다시 확인해 주세요.");
  process.exit(1);
}

console.log(link);
console.log("⚠️ 이 링크에는 가족 키가 들어 있어요. 1:1 대화로만 보내 주세요.");
