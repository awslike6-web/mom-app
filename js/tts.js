/**
 * Picks the clearest English voice available on the device (en-US -> en-GB -> any en).
 */
export function pickEnglishVoice(voices = []) {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const norm = (v) => String(v?.lang || "").toLowerCase().replace("_", "-");

  return (
    voices.find((v) => norm(v) === "en-us") ||
    voices.find((v) => norm(v).startsWith("en-us")) ||
    voices.find((v) => norm(v) === "en-gb") ||
    voices.find((v) => norm(v).startsWith("en-gb")) ||
    voices.find((v) => norm(v).startsWith("en")) ||
    null
  );
}

/**
 * Picks the clearest Korean voice available on the device (ko-KR -> any ko).
 */
export function pickKoreanVoice(voices = []) {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const norm = (v) => String(v?.lang || "").toLowerCase().replace("_", "-");

  return (
    voices.find((v) => norm(v) === "ko-kr") ||
    voices.find((v) => norm(v).startsWith("ko-kr")) ||
    voices.find((v) => norm(v).startsWith("ko")) ||
    null
  );
}

/**
 * Clamps TTS playback speed between 0.5x and 1.5x.
 */
export function clampRate(rate) {
  if (typeof rate !== "number" || Number.isNaN(rate)) return 0.85;
  return Math.min(1.5, Math.max(0.5, rate));
}

/**
 * Creates a mobile-safe Web Speech TTS controller (synchronous call inside user tap).
 */
export function createTts({ win = globalThis, getRate = () => 0.85 } = {}) {
  const synth = win?.speechSynthesis ?? null;
  const UtteranceCtor = win?.SpeechSynthesisUtterance ?? null;
  const supported = Boolean(synth && UtteranceCtor);
  let voicesListenerBound = false;

  function ensureVoicesListener() {
    if (!supported || voicesListenerBound) return;
    if (typeof synth.addEventListener === "function") {
      voicesListenerBound = true;
      synth.addEventListener("voiceschanged", () => {
        synth.getVoices?.();
      });
    }
  }

  return {
    supported,

    speak(text, { lang = "en-US", onEnd } = {}) {
      const clean = String(text || "").trim();
      if (!supported || !clean) return false;

      ensureVoicesListener();
      const voices = typeof synth.getVoices === "function" ? synth.getVoices() : [];
      const utter = new UtteranceCtor(clean);
      utter.lang = lang;
      utter.rate = clampRate(getRate());

      const lowerLang = lang.toLowerCase();
      if (lowerLang.startsWith("en")) {
        const chosen = pickEnglishVoice(voices);
        if (chosen) utter.voice = chosen;
      } else if (lowerLang.startsWith("ko")) {
        const chosen = pickKoreanVoice(voices);
        if (chosen) utter.voice = chosen;
      }

      if (typeof onEnd === "function") {
        utter.onend = () => onEnd();
        utter.onerror = () => onEnd();
      }

      try {
        synth.cancel?.();
        synth.speak(utter);
        return true;
      } catch {
        return false;
      }
    },

    stop() {
      if (!supported) return;
      try {
        synth.cancel?.();
      } catch {
        // ignore
      }
    },
  };
}
