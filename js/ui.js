/**
 * Escapes HTML special characters for safe innerHTML interpolation.
 */
export function escapeHtml(str = "") {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Creates a keyed async action lock to prevent double-taps from triggering concurrent requests.
 */
export function createActionLock() {
  const inFlight = new Set();

  return {
    isLocked(key) {
      return inFlight.has(key);
    },

    async run(key, asyncFn) {
      if (inFlight.has(key)) {
        return { skipped: true, value: undefined };
      }
      inFlight.add(key);
      try {
        const value = await asyncFn();
        return { skipped: false, value };
      } finally {
        inFlight.delete(key);
      }
    },
  };
}

/**
 * Temporarily disables button(s) while an async callback runs, restoring original state in finally.
 */
export async function withButtonLock(buttons, asyncFn, { busyText = "" } = {}) {
  const list = Array.isArray(buttons) ? buttons.filter(Boolean) : [buttons].filter(Boolean);
  const snapshots = list.map((btn) => ({
    btn,
    wasDisabled: btn.disabled,
    text: btn.textContent,
  }));

  for (const snap of snapshots) {
    snap.btn.disabled = true;
    snap.btn.setAttribute("aria-busy", "true");
    if (busyText && snap === snapshots[0]) {
      snap.btn.textContent = busyText;
    }
  }

  try {
    return await asyncFn();
  } finally {
    for (const snap of snapshots) {
      if (snap.btn.isConnected) {
        snap.btn.disabled = snap.wasDisabled;
        snap.btn.removeAttribute("aria-busy");
        if (busyText && snap === snapshots[0]) {
          snap.btn.textContent = snap.text;
        }
      }
    }
  }
}

/**
 * Shows a short-lived accessible toast message at the bottom of the screen.
 */
export function showToast(message, { tone = "info", durationMs = 2800 } = {}) {
  const doc = globalThis.document;
  const host = doc?.getElementById("toastHost");
  if (!host || !message) return;

  const el = doc.createElement("div");
  el.className = `toast${tone === "warn" ? " is-warn" : tone === "danger" ? " is-danger" : ""}`;
  el.textContent = String(message);
  host.appendChild(el);

  setTimeout(() => {
    el.remove();
  }, durationMs);
}

/**
 * Renders a non-blocking banner with an optional single action button.
 */
export function renderBanner(host, { tone = "info", text, actionLabel = "", onAction = null } = {}) {
  if (!host) return null;
  const doc = host.ownerDocument || globalThis.document;
  if (!doc || !text) return null;

  const box = doc.createElement("div");
  box.className = `banner${tone === "warn" ? " is-warn" : tone === "danger" ? " is-danger" : ""}`;
  box.setAttribute("role", "status");

  const p = doc.createElement("p");
  p.className = "banner-text";
  p.textContent = text;
  box.appendChild(p);

  if (actionLabel && typeof onAction === "function") {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-ghost btn-block";
    btn.textContent = actionLabel;
    btn.addEventListener("click", onAction);
    box.appendChild(btn);
  }

  host.appendChild(box);
  return box;
}

/**
 * Copies text to the clipboard using Clipboard API with a textarea fallback.
 */
export async function copyText(text) {
  const str = String(text ?? "");
  const nav = globalThis.navigator;
  if (nav?.clipboard?.writeText) {
    try {
      await nav.clipboard.writeText(str);
      return true;
    } catch {
      // Fallback below
    }
  }

  const doc = globalThis.document;
  if (!doc?.body) return false;
  const ta = doc.createElement("textarea");
  ta.value = str;
  ta.setAttribute("readonly", "");
  ta.className = "sr-copy-helper";
  doc.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = doc.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}
