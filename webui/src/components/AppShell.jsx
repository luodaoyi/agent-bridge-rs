import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { restartServerRequest } from "../api.js";
import { TerminalIOContext } from "../context/TerminalIOContext.jsx";
import {
  attentionQueueReducer,
  createInitialAttentionQueueState,
  orderGroups,
} from "../attentionQueue.js";
import { useCollapseState } from "../hooks/useCollapseState.js";
import { useInteractiveMode } from "../hooks/useInteractiveMode.js";
import { useSessionActions } from "../hooks/useSessionActions.js";
import { useSessionStream } from "../hooks/useSessionStream.js";
import { useVersionPolling } from "../hooks/useVersionPolling.js";
import { useI18n } from "../i18n/index.js";
import { groupSessions, reconcileGroups, sessionStats } from "../sessions.js";
import { EmptyState } from "./EmptyState.jsx";
import { Header } from "./Header.jsx";
import { Notice } from "./Notice.jsx";
import { StatsBar } from "./StatsBar.jsx";
import { SupervisorGroup } from "./SupervisorGroup.jsx";
import { UpdateBanner } from "./UpdateBanner.jsx";

function streamStatusText(connectionState, lastUpdated, t, formatClock) {
  if (connectionState === "initial") return t("stream.initial");
  if (connectionState === "retrying") return t("stream.retrying");
  if (connectionState === "disconnected") return t("stream.disconnected");
  if (lastUpdated) {
    return t("stream.updated", { time: formatClock(lastUpdated) });
  }
  return t("stream.waitingData");
}

export function AppShell() {
  const { t, locale, formatClock } = useI18n();
  const [notice, setNotice] = useState(null);
  const { interactive, setInteractive } = useInteractiveMode();
  const {
    sessions,
    loading,
    connectionState,
    lastUpdated,
    reconnect,
    loadingRef,
    setLoading,
    sendTerminalInput,
    sendTerminalResize,
    subscribeResizeAck,
    unconfirmedInputs,
    clearUnconfirmedInputs,
  } = useSessionStream({ setNotice });
  const {
    version,
    serverInfo,
    refreshServerInfo,
    visibleUpdate,
    dismissUpdate,
  } = useVersionPolling();
  const [restarting, setRestarting] = useState(false);
  const restartTimerRef = useRef(0);

  useEffect(() => () => window.clearTimeout(restartTimerRef.current), []);
  const {
    collapsedSessions,
    toggleSession,
    setAllSessionsExpanded,
  } = useCollapseState();
  const [queueState, dispatchQueue] = useReducer(
    attentionQueueReducer,
    undefined,
    createInitialAttentionQueueState,
  );
  const { closeSession, closeGroup } = useSessionActions({
    loadingRef,
    setLoading,
    setNotice,
  });

  const prevGroupsRef = useRef([]);
  const groups = useMemo(
    () => reconcileGroups(prevGroupsRef.current, groupSessions(sessions, locale)),
    [sessions, locale],
  );
  useEffect(() => {
    prevGroupsRef.current = groups;
  }, [groups]);

  // Reconcile classification, semantic recency, and auto-fold transitions
  // with the latest session snapshot.
  useEffect(() => {
    dispatchQueue({ type: "GROUP_SYNC", groups, interactive });
  }, [groups, interactive]);

  const orderedGroups = useMemo(
    () => orderGroups(groups, queueState),
    [groups, queueState],
  );
  const groupHandlersRef = useRef(new Map());
  const dispatchQueueRef = useRef(dispatchQueue);
  dispatchQueueRef.current = dispatchQueue;
  const interactiveRef = useRef(interactive);
  useLayoutEffect(() => {
    interactiveRef.current = interactive;
  }, [interactive]);

  const getGroupHandlers = (key) => {
    let handlers = groupHandlersRef.current.get(key);
    if (!handlers) {
      handlers = {
        onToggle: (open) =>
          dispatchQueueRef.current({ type: "GROUP_TOGGLE", key, open }),
        onFocus: () => dispatchQueueRef.current({ type: "GROUP_FOCUS", key }),
        onBlur: () =>
          dispatchQueueRef.current({
            type: "GROUP_BLUR",
            key,
            interactive: interactiveRef.current,
          }),
      };
      groupHandlersRef.current.set(key, handlers);
    }
    return handlers;
  };

  useEffect(() => {
    const activeKeys = new Set(groups.map(([key]) => key));
    for (const key of groupHandlersRef.current.keys()) {
      if (!activeKeys.has(key)) groupHandlersRef.current.delete(key);
    }
  }, [groups]);

  const stats = useMemo(() => sessionStats(sessions), [sessions]);

  const handleRestartServer = useCallback(async () => {
    const activeCount = sessions.filter(
      (item) => !["exited", "failed", "stopped"].includes(item.phase),
    ).length;
    if (
      activeCount > 0 &&
      !window.confirm(t("server.restartConfirm", { count: activeCount }))
    ) {
      return;
    }
    setRestarting(true);
    setNotice({ tone: "info", message: t("server.restarting") });
    try {
      await restartServerRequest();
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = window.setTimeout(() => {
        setRestarting(false);
        reconnect();
        refreshServerInfo();
      }, 900);
    } catch (error) {
      setRestarting(false);
      setNotice({
        tone: "danger",
        message: t("server.restartFailed", {
          detail: error?.message || t("error.unknown"),
        }),
      });
    }
  }, [sessions, t, reconnect, refreshServerInfo]);
  const showEmpty =
    sessions.length === 0 &&
    connectionState !== "initial" &&
    connectionState !== "retrying";
  const showConnecting =
    sessions.length === 0 &&
    (connectionState === "initial" || connectionState === "retrying");

  const terminalIO = useMemo(
    () => ({
      interactive,
      setInteractive,
      connectionState,
      subscribeResizeAck,
      sendTerminalInput,
      sendTerminalResize,
    }),
    [
      interactive,
      setInteractive,
      connectionState,
      subscribeResizeAck,
      sendTerminalInput,
      sendTerminalResize,
    ],
  );

  return (
    <TerminalIOContext.Provider value={terminalIO}>
      <div className="page app-shell">
        <a href="#session-board" className="skip-link">
          {t("app.skipToSessions")}
        </a>

        <Header
          version={version}
          serverInfo={serverInfo}
          connectionState={connectionState}
          loading={loading}
          restarting={restarting}
          interactive={interactive}
          onInteractiveChange={setInteractive}
          onReconnect={reconnect}
          onRestartServer={handleRestartServer}
          onExpandAll={() => {
            dispatchQueue({
              type: "GROUP_EXPAND_ALL",
              keys: groups.map(([key]) => key),
            });
            setAllSessionsExpanded(true, sessions);
          }}
          onCollapseAll={() => {
            dispatchQueue({
              type: "GROUP_COLLAPSE_ALL",
              keys: groups.map(([key]) => key),
            });
            setAllSessionsExpanded(false, sessions);
          }}
        />

        <div className="page-wrapper">
          <div className="page-body">
            <div className="container-xl">
              <StatsBar stats={stats} />

              <div className="stream-meta text-secondary small">
                <span data-stream-status={connectionState}>
                  {streamStatusText(connectionState, lastUpdated, t, formatClock)}
                </span>
                <span data-stream-mode="websocket">{t("stream.pushMode")}</span>
              </div>

              {(interactive ||
                unconfirmedInputs > 0 ||
                (visibleUpdate?.update_available && visibleUpdate?.latest) ||
                notice) ? (
                <div
                  className="page-floating-stack"
                  data-floating-stack="true"
                >
                  {interactive ? (
                    <div
                      className="alert alert-warning"
                      role="status"
                      data-interactive-warning="true"
                    >
                      {t("interactive.warning")}
                    </div>
                  ) : null}

                  {unconfirmedInputs > 0 ? (
                    <div
                      className="alert alert-danger"
                      role="alert"
                      data-input-indeterminate="true"
                    >
                      <div className="d-flex align-items-center justify-content-between gap-2">
                        <span>{t("interactive.indeterminate")}</span>
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-danger"
                          onClick={clearUnconfirmedInputs}
                          aria-label={t("interactive.dismissAria")}
                          data-input-indeterminate-dismiss="true"
                        >
                          {t("interactive.dismiss")}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <UpdateBanner version={visibleUpdate} onDismiss={dismissUpdate} />
                  <Notice notice={notice} />
                </div>
              ) : null}

              <main
                id="session-board"
                className="session-board"
                aria-label={t("board.aria")}
              >
                {orderedGroups.length ? (
                  orderedGroups.map(([key, ownerSessions]) => {
                    const owner = ownerSessions[0]?.owner ?? null;
                    const clientSessionId =
                      ownerSessions[0]?.client_session_id ?? null;
                    const handlers = getGroupHandlers(key);
                    return (
                      <SupervisorGroup
                        key={key}
                        groupKey={key}
                        owner={owner}
                        clientSessionId={clientSessionId}
                        sessions={ownerSessions}
                        collapsed={queueState.collapsed.has(key)}
                        collapsedSessions={collapsedSessions}
                        onToggle={handlers.onToggle}
                        onFocus={handlers.onFocus}
                        onBlur={handlers.onBlur}
                        onToggleSession={toggleSession}
                        onCloseGroup={closeGroup}
                        onCloseSession={closeSession}
                        busy={loading}
                      />
                    );
                  })
                ) : showConnecting ? (
                  <div
                    className="card empty-state-card"
                    role="status"
                    aria-live="polite"
                    data-connecting="true"
                  >
                    <div className="card-body empty">
                      <p className="empty-title">{t("connecting.title")}</p>
                      <p className="empty-subtitle text-secondary">
                        {t("connecting.body")}
                      </p>
                    </div>
                  </div>
                ) : showEmpty ? (
                  <EmptyState />
                ) : null}
              </main>
            </div>
          </div>
        </div>
      </div>
    </TerminalIOContext.Provider>
  );
}
