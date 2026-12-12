import { memo, useEffect, useState } from "react";
import { AlertTriangle, Bot, ChevronRight, CircleStop } from "lucide-react";
import { useI18n } from "../i18n/index.js";
import { useNow } from "../hooks/useNow.js";
import {
  activityOf,
  ageLabel,
  clientStateLabel,
  lifecycleCollapsedSummary,
  lifecycleHintModel,
} from "../sessions.js";
import { dangerButton } from "../utils/ui.js";
import { MetaField } from "./MetaField.jsx";
import { SessionLifecycleHint } from "./SessionLifecycleHint.jsx";
import { ActivityBadge, LifecycleBadge } from "./StatusBadge.jsx";
import { Terminal } from "./Terminal.jsx";

function relativeAgeDelayMs(updatedAtMs, now) {
  const ageMs = Math.max(0, now - updatedAtMs);
  if (ageMs < 60_000) return 5_000;
  if (ageMs < 3_600_000) return 60_000 - (ageMs % 60_000) + 50;
  return 3_600_000 - (ageMs % 3_600_000) + 50;
}

function RelativeAge({ updatedAtMs, locale }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const current = Date.now();
    const id = window.setTimeout(
      () => setNow(Date.now()),
      relativeAgeDelayMs(updatedAtMs, current),
    );
    return () => window.clearTimeout(id);
  }, [updatedAtMs, now]);

  return ageLabel(updatedAtMs, now, locale);
}

function workerDisplay(worker) {
  if (worker === "codex") return "Codex";
  if (worker === "grok") return "Grok";
  if (worker === "pi") return "Pi";
  return null;
}

export const SubagentCard = memo(function SubagentCard({
  session,
  heightKey,
  collapsed,
  onToggle,
  onClose,
  busy,
}) {
  const { t, locale } = useI18n();
  const activity = activityOf(session);
  const title = session.title || session.session;
  const workerBadge = workerDisplay(session.worker);
  const hint = lifecycleHintModel(session);
  const riskStates = hint.kind === "orphaned" || hint.kind === "closing";
  // Single local clock per orphaned session: shared by collapsed summary + banner.
  const needsClock = hint.kind === "orphaned" && hint.deadlineMs != null;
  const now = useNow(needsClock);
  const riskSummary = lifecycleCollapsedSummary(session, t, locale, now);
  const hasLifecycleHint = hint.kind !== "none";
  const hasWaitingReason = Boolean(session.waiting_reason);
  const hasFloatingAlerts = hasLifecycleHint || hasWaitingReason;
  const [alertsOpen, setAlertsOpen] = useState(true);

  return (
    <details
      className="session subagent-card"
      data-session={session.session}
      open={!collapsed}
      onToggle={(event) =>
        onToggle(session.session, event.currentTarget.open)
      }
    >
      <summary className="subagent-summary">
        <ChevronRight
          aria-hidden="true"
          className="subagent-chevron"
          size={16}
        />
        <span className="avatar avatar-sm bg-teal-lt text-teal subagent-icon">
          <Bot aria-hidden="true" size={15} />
        </span>
        <ActivityBadge activity={activity} phase={session.phase} />
        <LifecycleBadge
          clientState={session.client_state}
          className={riskStates ? "" : "lifecycle-secondary"}
        />
        <div className="subagent-copy">
          <div className="subagent-title-row">
            <span className="subheader">
              {t("session.subagent")}
            </span>
            {workerBadge ? (
              <span className="badge bg-blue-lt text-blue">
                {workerBadge}
              </span>
            ) : null}
            <h3
              className="subagent-title"
              title={title}
            >
              {title}
            </h3>
          </div>
          {collapsed ? (
            <p
              className={`subagent-collapsed text-secondary ${riskStates ? "text-danger fw-semibold" : ""}`}
              data-lifecycle-collapsed={riskStates ? hint.kind : undefined}
            >
              {riskSummary ? `${riskSummary} · ` : ""}
              {session.session}
              {session.tool_name ? ` · ${session.tool_name}` : ""}
              {session.waiting_reason
                ? ` · ${t("session.waitingCollapsed", { reason: session.waiting_reason })}`
                : ""}
            </p>
          ) : null}
        </div>
        {hasFloatingAlerts ? (
          <button
            type="button"
            className={`badge subagent-alert-trigger ${riskStates ? "badge-cleanup" : "badge-waiting"}`}
            data-alert-badge="true"
            aria-expanded={alertsOpen}
            title={
              session.waiting_reason
                ? t("session.waitingNote", { reason: session.waiting_reason })
                : riskSummary || clientStateLabel(session.client_state, t)
            }
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setAlertsOpen((prev) => !prev);
            }}
          >
            <AlertTriangle aria-hidden="true" size={12} />
            <span>
              {hasLifecycleHint
                ? clientStateLabel(session.client_state, t)
                : t("activity.waiting")}
            </span>
          </button>
        ) : null}
        <button
          className={`${dangerButton} subagent-close`}
          type="button"
          disabled={busy}
          aria-label={t("session.closeAria", { id: session.session })}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onClose(session.session);
          }}
        >
          <CircleStop aria-hidden="true" size={14} />
          <span>{t("session.close")}</span>
        </button>
      </summary>
      {/* Always keep body mounted so xterm survives collapse without losing stream. */}
      <div className="subagent-body">
        {hasFloatingAlerts && alertsOpen ? (
          <div
            className="subagent-floating-alerts"
            data-floating-alerts="true"
          >
            <SessionLifecycleHint session={session} now={now} />
            {hasWaitingReason ? (
              <p className="alert alert-warning waiting-note" data-waiting-overlay="true">
                {t("session.waitingNote", { reason: session.waiting_reason })}
              </p>
            ) : null}
          </div>
        ) : null}
        <div className="meta-grid">
          <MetaField label={t("session.meta.id")} title={session.session}>
            {session.session}
          </MetaField>
          <MetaField label={t("session.meta.pid")}>
            {t("session.meta.pidValue", {
              pid: session.process_id ?? "-",
            })}
          </MetaField>
          <MetaField label={t("session.meta.updated")}>
            <RelativeAge updatedAtMs={session.updated_at_ms} locale={locale} />
          </MetaField>
          <MetaField label={t("session.meta.client")}>
            {clientStateLabel(session.client_state, t)}
          </MetaField>
          <MetaField
            label={t("session.meta.hook")}
            title={session.hook_event || undefined}
          >
            {session.hook_event || "-"}
          </MetaField>
          <MetaField
            label={t("session.meta.tool")}
            title={session.tool_name || undefined}
          >
            {session.tool_name || "-"}
          </MetaField>
          <MetaField
            label={t("session.meta.cwd")}
            title={session.cwd || undefined}
            wide
          >
            {session.cwd || "-"}
          </MetaField>
        </div>
        <Terminal
          id={session.session}
          heightKey={heightKey}
          rows={session.rows}
          cols={session.cols}
          label={t("session.terminalAria", { title })}
        />
      </div>
    </details>
  );
});
