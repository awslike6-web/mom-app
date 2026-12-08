const WORD_TOKEN_RE = /[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g;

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
  if (typeof rate !== "number" || Number.isNaN(rate)) return 0.9;
  return Math.min(1.5, Math.max(0.5, rate));
}

/**
 * Splits English text into word tokens while keeping contractions (Let's, don't) and hyphens (Wi-Fi) intact.
 */
export function tokenizeWords(text = "") {
  const src = String(text ?? "");
  if (!src) return [];
  const tokens = [];
  const re = new RegExp(WORD_TOKEN_RE.source, "g");
  let match;
  while ((match = re.exec(src)) !== null) {
    tokens.push({
      word: match[0],
      start: match.index,
      end: match.index + match[0].length,
      index: tokens.length,
    });
  }
  return tokens;
}

/**
 * Renders text as HTML preserving original spacing/punctuation and wrapping word tokens in highlight spans.
 */
export function renderWordHighlightHtml(text = "", escapeHtmlFn = (s) => String(s)) {
  const src = String(text ?? "");
  if (!src) return "";
  const tokens = tokenizeWords(src);
  if (tokens.length === 0) return escapeHtmlFn(src);

  let html = "";
  let cursor = 0;
  for (const tok of tokens) {
    if (tok.start > cursor) {
      html += escapeHtmlFn(src.slice(cursor, tok.start));
    }
    html += `<span class="tts-word" data-word-idx="${tok.index}">${escapeHtmlFn(tok.word)}</span>`;
    cursor = tok.end;
  }
  if (cursor < src.length) {
    html += escapeHtmlFn(src.slice(cursor));
  }
  return html;
}

/**
 * Creates a mobile-safe Web Speech TTS controller (synchronous call inside user tap).
 */
export function createTts({ win = globalThis, getRate = () => 0.9 } = {}) {
  const synth = win?.speechSynthesis ?? null;
  const UtteranceCtor = win?.SpeechSynthesisUtterance ?? null;
  const supported = Boolean(synth && UtteranceCtor);
  let voicesListenerBound = false;
  let currentPlaybackId = 0;
  let activeMode = null;
  let activeStopCallback = null;

  function ensureVoicesListener() {
    if (!supported || voicesListenerBound) return;
    if (typeof synth.addEventListener === "function") {
      voicesListenerBound = true;
      synth.addEventListener("voiceschanged", () => {
        synth.getVoices?.();
      });
    }
  }

  function resolveVoice(lang, voices) {
    const lowerLang = lang.toLowerCase();
    if (lowerLang.startsWith("en")) return pickEnglishVoice(voices);
    if (lowerLang.startsWith("ko")) return pickKoreanVoice(voices);
    return null;
  }

  function clearActiveSession(notify = true) {
    currentPlaybackId += 1;
    const prevStop = activeStopCallback;
    activeMode = null;
    activeStopCallback = null;
    if (notify && typeof prevStop === "function") {
      prevStop();
    }
    return currentPlaybackId;
  }

  return {
    supported,

    isWordByWordPlaying() {
      return activeMode === "word-by-word";
    },

    speak(text, { lang = "en-US", onEnd } = {}) {
      const clean = String(text || "").trim();
      if (!supported || !clean) return false;

      ensureVoicesListener();
      const myId = clearActiveSession(true);
      activeMode = "single";

      const voices = typeof synth.getVoices === "function" ? synth.getVoices() : [];
      const utter = new UtteranceCtor(clean);
      utter.lang = lang;
      utter.rate = clampRate(getRate());
      const chosen = resolveVoice(lang, voices);
      if (chosen) utter.voice = chosen;

      const finish = () => {
        if (myId !== currentPlaybackId) return;
        activeMode = null;
        if (typeof onEnd === "function") onEnd();
      };
      utter.onend = finish;
      utter.onerror = finish;

      try {
        synth.cancel?.();
        synth.speak(utter);
        return true;
      } catch {
        if (myId === currentPlaybackId) activeMode = null;
        return false;
      }
    },

    speakWordByWord(text, { lang = "en-US", onWordStart, onDone, onStop } = {}) {
      const tokens = tokenizeWords(text);
      if (!supported || tokens.length === 0) return false;

      ensureVoicesListener();
      const myId = clearActiveSession(true);
      activeMode = "word-by-word";
      activeStopCallback = typeof onStop === "function" ? onStop : null;

      const voices = typeof synth.getVoices === "function" ? synth.getVoices() : [];
      const chosen = resolveVoice(lang, voices);
      const rate = clampRate(getRate());

      const utterances = tokens.map((tok, idx) => {
        const utter = new UtteranceCtor(tok.word);
        utter.lang = lang;
        utter.rate = rate;
        if (chosen) utter.voice = chosen;

        utter.onstart = () => {
          if (myId !== currentPlaybackId) return;
          onWordStart?.(idx, tok);
        };

        if (idx === tokens.length - 1) {
          const finishAll = () => {
            if (myId !== currentPlaybackId) return;
            activeMode = null;
            activeStopCallback = null;
            onDone?.();
          };
          utter.onend = finishAll;
          utter.onerror = finishAll;
        }
        return utter;
      });

      try {
        synth.cancel?.();
        for (const utter of utterances) {
          synth.speak(utter);
        }
        return true;
      } catch {
        if (myId === currentPlaybackId) {
          activeMode = null;
          activeStopCallback = null;
        }
        return false;
      }
    },

    stop() {
      clearActiveSession(true);
      if (!supported) return;
      try {
        synth.cancel?.();
      } catch {
        // ignore
      }
    },
  };
}
