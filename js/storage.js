/**
 * Creates a safe localStorage wrapper that falls back cleanly in private mode or Node tests.
 */
export function createStore(backend) {
  const resolveBackend = () => {
    if (backend !== undefined) return backend;
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  };

  return {
    getString(key, fallback = "") {
      const target = resolveBackend();
      if (!target) return fallback;
      try {
        const val = target.getItem(key);
        return typeof val === "string" ? val : fallback;
      } catch {
        return fallback;
      }
    },

    setString(key, value) {
      const target = resolveBackend();
      if (!target) return false;
      try {
        target.setItem(key, String(value ?? ""));
        return true;
      } catch {
        return false;
      }
    },

    getJson(key, fallback = null) {
      const raw = this.getString(key, "");
      if (!raw) return fallback;
      try {
        const parsed = JSON.parse(raw);
        return parsed ?? fallback;
      } catch {
        return fallback;
      }
    },

    setJson(key, value) {
      try {
        return this.setString(key, JSON.stringify(value));
      } catch {
        return false;
      }
    },

    remove(key) {
      const target = resolveBackend();
      if (!target) return false;
      try {
        target.removeItem(key);
        return true;
      } catch {
        return false;
      }
    },
  };
}
