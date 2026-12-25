import {
  formatAge,
  formatCountdown,
  formatDurationMs,
  formatNumber,
  formatRemaining,
} from "./i18n/format.js";
import { createTranslator } from "./i18n/translate.js";

export const STOPPED_PHASES = new Set(["exited", "failed", "stopped"]);

export const workerLabels = {
  codex: "Codex",
  pi: "Pi",
  opencode: "OpenCode",
  agy: "AGY",
  dsh: "DSH",
};

export function activityOf(session) {
  if (STOPPED_PHASES.has(session.phase)) return "stopped";
  if (session.activity && session.activity !== "unknown") {
    return session.activity;
  }
  if (session.phase === "idle") return "done";
  if (["starting", "running"].includes(session.phase)) return "working";
  return "unknown";
}

export function activityLabel(activity, t = createTranslator("en")) {
  const key = {
    working: "activity.working",
    waiting: "activity.waiting",
    done: "activity.done",
    stopped: "activity.stopped",
    unknown: "activity.unknown",
  }[activity];
  return key ? t(key) : activity;
}

export function ownerKey(owner) {
  return owner == null ? "missing-owner" : `owner:${owner}`;
}

export function sessionGroupKey(session) {
  return session.client_session_id
    ? `client:${session.client_session_id}`
    : ownerKey(session.owner ?? null);
}

export function groupSessions(sessions, locale = "en") {
  const grouped = new Map();
  for (const session of sessions) {
    const key = sessionGroupKey(session);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(session);
  }
  for (const group of grouped.values()) {
    group.sort((left, right) => {
      const leftCreated =
        typeof left.created_at_ms === "number" && Number.isFinite(left.created_at_ms)
          ? left.created_at_ms
          : 0;
      const rightCreated =
        typeof right.created_at_ms === "number" && Number.isFinite(right.created_at_ms)
          ? right.created_at_ms
          : 0;
      if (leftCreated !== rightCreated) return leftCreated - rightCreated;
      const a = String(left.session ?? "");
      const b = String(right.session ?? "");
      return a < b ? -1 : a > b ? 1 : 0;
    });
  }
  return [...grouped.entries()].sort(([, left], [, right]) =>
    String(left[0]?.owner ?? "").localeCompare(
      String(right[0]?.owner ?? ""),
      locale,
    ),
  );
}

export function sessionStats(sessions) {
  const activities = sessions.map(activityOf);
  return {
    owners: new Set(sessions.map(sessionGroupKey)).size,
    sessions: sessions.length,
    working: activities.filter((activity) => activity === "working").length,
    waiting: activities.filter((activity) => activity === "waiting").length,
    done: activities.filter((activity) => activity === "done").length,
  };
}

export function clientStateLabel(state, t = createTranslator("en")) {
  const key = {
    unmanaged: "client.unmanaged",
    connected: "client.connected",
    disconnected: "client.disconnected",
    orphaned: "client.orphaned",
    closing: "client.closing",
  }[state];
  return key ? t(key) : t("client.unknown");
}

/** Visual lifecycle for Codex lease / cleanup pipeline. */
export function clientLifecycle(state) {
  return (
    {
      unmanaged: "unmanaged",
      connected: "connected",
      disconnected: "disconnected",
      orphaned: "cleanup",
      closing: "cleanup",
    }[state] ?? "unknown"
  );
}

export function clientLifecycleLabel(state, t = createTranslator("en")) {
  const key = {
    unmanaged: "lifecycle.unmanaged",
    connected: "lifecycle.connected",
    disconnected: "lifecycle.disconnected",
    orphaned: "lifecycle.orphaned",
    closing: "lifecycle.closing",
  }[state];
  return key ? t(key) : t("lifecycle.unknown");
}

export function dominantClientState(sessions) {
  const priority = [
    "closing",
    "orphaned",
    "disconnected",
    "connected",
    "unmanaged",
  ];
  for (const state of priority) {
    if (sessions.some((session) => session.client_state === state)) {
      return state;
    }
  }
  return sessions[0]?.client_state ?? "unmanaged";
}

export function groupSummary(
  sessions,
  t = createTranslator("en"),
  locale = "en",
) {
  const counts = { working: 0, waiting: 0, done: 0 };
  for (const session of sessions) {
    const activity = activityOf(session);
    if (activity in counts) counts[activity] += 1;
  }
  const n = (value) => formatNumber(value, locale);
  return (
    [
      counts.working &&
        t("group.summary.working", { n: n(counts.working) }),
      counts.waiting &&
        t("group.summary.waiting", { n: n(counts.waiting) }),
      counts.done && t("group.summary.done", { n: n(counts.done) }),
    ]
      .filter(Boolean)
      .join(t("group.summary.sep")) || t("group.summary.none")
  );
}

export function ageLabel(updatedAt, now = Date.now(), locale = "en") {
  return formatAge(updatedAt, now, locale);
}

export function remainingLabel(deadline, now = Date.now(), locale = "en") {
  return formatRemaining(deadline, now, locale);
}

export function countdownLabel(deadline, now = Date.now(), locale = "en") {
  return formatCountdown(deadline, now, locale);
}

export function durationMsLabel(ms, locale = "en") {
  return formatDurationMs(ms, locale);
}

/** Optional wire ms field: accept only finite non-negative numbers. */
export function optionalDurationMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

/**
 * Pure lifecycle model for managed-session auto-close UI.
 * Unmanaged and connected return kind "none" (no keep-alive / lease prose).
 * Disconnected keeps a compact offline notice; orphaned/closing are risk states.
 * Missing deadline fields stay null — never invent defaults.
 */
export function lifecycleHintModel(session) {
  const state = session?.client_state;
  if (!state || state === "unmanaged" || state === "connected") {
    return { kind: "none" };
  }
  const deadlineMs = optionalDurationMs(session.auto_close_at_ms);

  if (state === "disconnected") {
    return { kind: "disconnected" };
  }
  if (state === "orphaned") {
    return { kind: "orphaned", deadlineMs };
  }
  if (state === "closing") {
    return { kind: "closing" };
  }
  return { kind: "none" };
}

/**
 * Short risk line for the collapsed summary row.
 * Only orphaned/closing produce text so the fold still shows auto-close risk.
 */
export function lifecycleCollapsedSummary(
  session,
  t = createTranslator("en"),
  locale = "en",
  now = Date.now(),
) {
  const model = lifecycleHintModel(session);
  if (model.kind === "closing") {
    return t("session.lifecycle.collapsedClosing");
  }
  if (model.kind === "orphaned") {
    if (model.deadlineMs == null) {
      return t("session.lifecycle.collapsedOrphanedUnknown");
    }
    if (now >= model.deadlineMs) {
      return t("session.lifecycle.collapsedOrphanedDue");
    }
    return t("session.lifecycle.collapsedOrphaned", {
      remaining: formatCountdown(model.deadlineMs, now, locale),
    });
  }
  return null;
}

export function sessionSignature(session) {
  return JSON.stringify([
    session.session,
    session.worker,
    session.client_kind,
    session.owner,
    session.client_session_id,
    session.client_state,
    session.client_lease_ms,
    session.orphan_grace_ms,
    session.orphaned_at_ms,
    session.auto_close_at_ms,
    session.phase,
    session.exit_code ?? "",
    session.error ?? "",
    session.title,
    session.cwd,
    session.model,
    session.sandbox,
    session.dangerously_bypass,
    session.process_id,
    session.activity,
    session.hook_event,
    session.hook_at_ms,
    session.tool_name,
    session.waiting_reason,
    session.rows,
    session.cols,
  ]);
}

export function reconcileSessions(prevSessions, nextSessions, prevSignatures = null) {
  const nextSignatures = new Map();
  let globalChanged = !Array.isArray(prevSessions) || prevSessions.length !== nextSessions.length;

  for (let i = 0; i < nextSessions.length; i += 1) {
    const next = nextSessions[i];
    const sig = sessionSignature(next);
    nextSignatures.set(next.session, sig);
    if (!globalChanged && prevSignatures) {
      const prev = prevSessions[i];
      if (!prev || prev.session !== next.session || prevSignatures.get(prev.session) !== sig) {
        globalChanged = true;
      }
    }
  }

  if (prevSignatures && !globalChanged) {
    return { sessions: prevSessions, signatures: nextSignatures, changed: false };
  }

  if (!Array.isArray(prevSessions) || prevSessions.length === 0) {
    return { sessions: nextSessions, signatures: nextSignatures, changed: true };
  }

  const prevById = new Map();
  for (const prev of prevSessions) {
    prevById.set(prev.session, {
      session: prev,
      sig: prevSignatures?.get(prev.session) ?? sessionSignature(prev),
    });
  }

  let listChanged = prevSessions.length !== nextSessions.length;
  const reconciled = nextSessions.map((next, index) => {
    const entry = prevById.get(next.session);
    const nextSig = nextSignatures.get(next.session);
    const timestampsMatch =
      entry &&
      entry.session.updated_at_ms === next.updated_at_ms &&
      entry.session.last_output_at_ms === next.last_output_at_ms &&
      entry.session.created_at_ms === next.created_at_ms;
    if (entry && entry.sig === nextSig && timestampsMatch) {
      if (prevSessions[index] !== entry.session) {
        listChanged = true;
      }
      return entry.session;
    }
    listChanged = true;
    return next;
  });

  return {
    sessions: listChanged ? reconciled : prevSessions,
    signatures: nextSignatures,
    changed: listChanged,
  };
}

export function reconcileGroups(prevGroups, nextGroups) {
  if (!Array.isArray(prevGroups) || prevGroups.length === 0) {
    return nextGroups;
  }
  const prevMap = new Map(prevGroups);
  let changed = prevGroups.length !== nextGroups.length;
  const reconciled = nextGroups.map(([key, sessions], index) => {
    const prevSessions = prevMap.get(key);
    if (
      prevSessions &&
      prevSessions.length === sessions.length &&
      prevSessions.every((item, itemIndex) => item === sessions[itemIndex])
    ) {
      if (prevGroups[index]?.[0] === key) {
        return prevGroups[index];
      }
      changed = true;
      return [key, prevSessions];
    }
    changed = true;
    return [key, sessions];
  });
  return changed ? reconciled : prevGroups;
}
