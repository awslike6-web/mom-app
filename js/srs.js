import { CONFIG } from "./config.js";

/**
 * Returns the YYYY-MM-DD date string in KST (Asia/Seoul).
 */
export function getKstDateString(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const map = {};
  for (const part of parts) {
    map[part.type] = part.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

function toUtcDayMs(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return ms;
}

/**
 * Computes whole calendar days between two YYYY-MM-DD dates.
 */
export function daysBetween(fromYmd, toYmd) {
  const a = toUtcDayMs(fromYmd);
  const b = toUtcDayMs(toYmd);
  if (a === null || b === null) return 0;
  return Math.floor((b - a) / 86400000);
}

/**
 * Formats review count into a friendly Korean mastery label matching the worker.
 */
export function formatMasteryLabel(count) {
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (n <= 0) return "새 표현";
  if (n >= CONFIG.MASTERY_TARGET) return "익힘 완료";
  return `복습 중 (${n}/${CONFIG.MASTERY_TARGET})`;
}

/**
 * Evaluates SRS status for a single item on the given KST date.
 */
export function evaluateItem(item, todayKst) {
  const count = typeof item?.reviewCount === "number" && !Number.isNaN(item.reviewCount)
    ? Math.max(0, Math.floor(item.reviewCount))
    : 0;
  const lastDate = typeof item?.lastReviewedAt === "string" ? item.lastReviewedAt.trim() : "";

  if (count <= 0 || !lastDate) {
    return { status: "new", overdueDays: 0, daysLeft: 0 };
  }

  if (lastDate === todayKst) {
    return { status: "doneToday", overdueDays: 0, daysLeft: 1 };
  }

  const intervals = CONFIG.SRS_INTERVAL_DAYS;
  const intervalDays = intervals[Math.min(count, intervals.length - 1)];
  const elapsed = Math.max(0, daysBetween(lastDate, todayKst));
  const overdueDays = elapsed - intervalDays;

  if (overdueDays >= 0) {
    return { status: "due", overdueDays, daysLeft: 0 };
  }

  return { status: "upcoming", overdueDays: 0, daysLeft: intervalDays - elapsed };
}

/**
 * Builds today's capped review deck: overdue reviews first, then new expressions.
 */
export function buildTodayDeck(items = [], todayKst, dailyLimit = 5) {
  const limit = Math.max(1, Math.min(20, Math.round(dailyLimit || 5)));
  const dueList = [];
  const newList = [];
  let doneTodayCount = 0;

  for (const item of items) {
    if (!item || !item.term) continue;
    const ev = evaluateItem(item, todayKst);
    if (ev.status === "due") {
      dueList.push({ item, ev });
    } else if (ev.status === "new") {
      newList.push({ item, ev });
    } else if (ev.status === "doneToday") {
      doneTodayCount += 1;
    }
  }

  dueList.sort((a, b) => {
    if (b.ev.overdueDays !== a.ev.overdueDays) return b.ev.overdueDays - a.ev.overdueDays;
    const countDiff = (a.item.reviewCount || 0) - (b.item.reviewCount || 0);
    if (countDiff !== 0) return countDiff;
    return String(a.item.id).localeCompare(String(b.item.id));
  });

  newList.sort((a, b) => {
    const tA = String(a.item.createdTime || "");
    const tB = String(b.item.createdTime || "");
    if (tB !== tA) return tB.localeCompare(tA);
    return String(a.item.id).localeCompare(String(b.item.id));
  });

  const pickedDue = dueList.slice(0, limit).map((e) => e.item);
  const remaining = Math.max(0, limit - pickedDue.length);
  const pickedNew = newList.slice(0, remaining).map((e) => e.item);

  return {
    deck: [...pickedDue, ...pickedNew],
    dueCount: pickedDue.length,
    newCount: pickedNew.length,
    doneTodayCount,
    totalItems: items.length,
  };
}

/**
 * Creates an immutable review session state from a deck.
 */
export function createSession(deck = []) {
  const queue = deck.map((it) => it.id);
  return {
    queue,
    requeued: [],
    knownCount: 0,
    againCount: 0,
    total: queue.length,
  };
}

export function currentId(session) {
  return session?.queue?.[0] ?? null;
}

export function isSessionDone(session) {
  return !session?.queue || session.queue.length === 0;
}

/**
 * Advances session state after answering "know" or "again" (requeues once per item).
 */
export function answerSession(session, id, outcome) {
  if (!session || !Array.isArray(session.queue) || session.queue[0] !== id) {
    return session;
  }
  const rest = session.queue.slice(1);
  if (outcome === "know") {
    return {
      ...session,
      queue: rest,
      knownCount: session.knownCount + 1,
    };
  }
  if (!session.requeued.includes(id)) {
    return {
      ...session,
      queue: [...rest, id],
      requeued: [...session.requeued, id],
    };
  }
  return {
    ...session,
    queue: rest,
    againCount: session.againCount + 1,
  };
}

/**
 * Applies a "know" review locally with same-day idempotency.
 */
export function applyLocalKnow(item, todayKst) {
  const prevCount = typeof item?.reviewCount === "number" && !Number.isNaN(item.reviewCount)
    ? Math.max(0, Math.floor(item.reviewCount))
    : 0;
  const prevDate = typeof item?.lastReviewedAt === "string" ? item.lastReviewedAt.trim() : "";
  if (prevDate === todayKst) {
    return { item, alreadyReviewedToday: true };
  }
  const nextCount = prevCount + 1;
  return {
    alreadyReviewedToday: false,
    item: {
      ...item,
      reviewCount: nextCount,
      lastReviewedAt: todayKst,
      mastery: formatMasteryLabel(nextCount),
    },
  };
}
