import { memo, useCallback, useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerm } from "@xterm/xterm";
import { useTerminalIO } from "../context/TerminalIOContext.jsx";
import { useI18n } from "../i18n/index.js";
import {
  decodeBase64ToUint8Array,
  encodeUtf8ToBase64,
} from "../utils/base64.js";
import { subscribeTerminal } from "../utils/terminalFeeds.js";
import { createEmptySyncOutputFilter } from "../utils/terminalFilter.js";
import { clampTerminalGrid } from "../utils/terminalGrid.js";
import {
  TERMINAL_HEIGHT_DEFAULT,
  TERMINAL_HEIGHT_MIN,
  canFitElement,
  clampTerminalHeight,
  maxTerminalHeight,
  readTerminalHeight,
  subscribeTerminalHeight,
  writeTerminalHeight,
} from "../utils/terminalHeight.js";
import {
  TERMINAL_FONT_FAMILY,
  readTerminalTheme,
} from "../utils/terminalTheme.js";

const DEFAULT_ROWS = 24;
const DEFAULT_COLS = 80;
const RESIZE_STEP_PX = 24;
const RESIZE_DEBOUNCE_MS = 120;
const COALESCE_MAX_BYTES = 256 * 1024;
/** Bounded delay before one automatic resize retry after an immediate send
 *  failure, routed through the existing scheduleFit flow. */
export const RESIZE_RETRY_MS = 300;
/** Cap on consecutive automatic resize retries: after this many failures the
 *  terminal stops retrying on its own and waits for the next natural trigger
 *  (user resize, reconnect, negative ack). */
export const RESIZE_RETRY_MAX = 3;

function safeRows(rows) {
  const value = Number(rows);
  if (!Number.isFinite(value) || value < 1) return DEFAULT_ROWS;
  return Math.min(Math.floor(value), 500);
}

function safeCols(cols) {
  const value = Number(cols);
  if (!Number.isFinite(value) || value < 1) return DEFAULT_COLS;
  return Math.min(Math.floor(value), 500);
}

function concatUint8Arrays(chunks, totalLength) {
  if (chunks.length === 1) return chunks[0];
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

function isFocusLostToFallback() {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  return (
    !active ||
    active === document.body ||
    active === document.documentElement
  );
}

/**
 * Per-terminal FIFO drain for xterm writes.
 * xterm `write(data, callback)` parses asynchronously; a later `reset()` must
 * not run until earlier queued writes' callbacks have fired, and a reset entry
 * must complete its snapshot write before later appends.
 */
export function createTerminalWriteQueue(term, options = {}) {
  const {
    isFocused,
    isFocusLost = isFocusLostToFallback,
    containsTarget,
  } = options;
  const queue = [];
  const syncFilter = createEmptySyncOutputFilter();
  let busy = false;
  let disposed = false;
  let cleanupActiveFocusListener = null;

  const writeBytes = (bytes, done) => {
    if (disposed) {
      done();
      return;
    }
    if (!bytes || bytes.length === 0) {
      done();
      return;
    }
    try {
      term.write(bytes, () => {
        done();
      });
    } catch {
      done();
    }
  };

  const pump = () => {
    if (disposed || busy) return;
    while (queue.length > 0 && !disposed) {
      const entry = queue.shift();
      if (!entry) continue;
      if (entry.reset) {
        syncFilter.reset();
        const bytes = syncFilter.filter(
          decodeBase64ToUint8Array(entry.data_base64),
        );
        const wasFocused = Boolean(isFocused?.());
        let focusTransferListener = null;
        let pointerDownListener = null;
        let focusTransferredOut = false;
        const cleanupFocusListener = () => {
          if (typeof document !== "undefined") {
            if (focusTransferListener) {
              document.removeEventListener("focusin", focusTransferListener, true);
              focusTransferListener = null;
            }
            if (pointerDownListener) {
              document.removeEventListener("pointerdown", pointerDownListener, true);
              pointerDownListener = null;
            }
          }
          if (cleanupActiveFocusListener === cleanupFocusListener) {
            cleanupActiveFocusListener = null;
          }
        };
        const restoreFocusIfLost = () => {
          if (
            !disposed &&
            !focusTransferredOut &&
            wasFocused &&
            !isFocused?.() &&
            isFocusLost() &&
            typeof term.focus === "function"
          ) {
            term.focus();
          }
        };
        if (!disposed && wasFocused && typeof document !== "undefined") {
          focusTransferListener = () => {
            if (!isFocused?.() && !isFocusLost()) {
              focusTransferredOut = true;
              cleanupFocusListener();
            }
          };
          document.addEventListener("focusin", focusTransferListener, true);
          if (containsTarget) {
            pointerDownListener = (event) => {
              if (!containsTarget(event.target)) {
                focusTransferredOut = true;
                cleanupFocusListener();
              }
            };
            document.addEventListener("pointerdown", pointerDownListener, true);
          }
          cleanupActiveFocusListener = cleanupFocusListener;
        }
        busy = true;
        try {
          term.reset();
        } catch {
          /* ignore reset races after dispose */
        }
        restoreFocusIfLost();
        writeBytes(bytes, () => {
          cleanupFocusListener();
          busy = false;
          if (disposed) {
            queue.length = 0;
            return;
          }
          restoreFocusIfLost();
          pump();
        });
        return;
      }

      // Coalesce consecutive non-reset delta entries in the backlog so xterm
      // parses one chunk instead of scheduling back-to-back DOM renders.
      const chunks = [];
      let totalBytes = 0;
      const firstBytes = syncFilter.filter(
        decodeBase64ToUint8Array(entry.data_base64),
      );
      if (firstBytes.length > 0) {
        chunks.push(firstBytes);
        totalBytes += firstBytes.length;
      }
      while (
        queue.length > 0 &&
        !queue[0].reset &&
        totalBytes < COALESCE_MAX_BYTES
      ) {
        const next = queue.shift();
        if (!next) continue;
        const nextBytes = syncFilter.filter(
          decodeBase64ToUint8Array(next.data_base64),
        );
        if (nextBytes.length > 0) {
          chunks.push(nextBytes);
          totalBytes += nextBytes.length;
        }
      }

      if (totalBytes === 0) {
        continue;
      }

      busy = true;
      writeBytes(concatUint8Arrays(chunks, totalBytes), () => {
        busy = false;
        if (disposed) {
          queue.length = 0;
          return;
        }
        pump();
      });
      return;
    }
  };

  return {
    enqueue(entry) {
      if (disposed || !entry) return;
      queue.push(entry);
      pump();
    },
    dispose() {
      disposed = true;
      cleanupActiveFocusListener?.();
      queue.length = 0;
      syncFilter.reset();
    },
    get pending() {
      return queue.length;
    },
    get isBusy() {
      return busy;
    },
  };
}

/**
 * Schedule FitAddon.fit only when the host has a real non-zero box.
 * Returns true when fit ran.
 */
export function fitTerminalHost(fitAddon, host) {
  if (!fitAddon || !canFitElement(host)) return false;
  try {
    fitAddon.fit();
    return true;
  } catch {
    return false;
  }
}

export function fitWithFocusPreservation(
  fitAddon,
  host,
  term,
  isFocusLost = isFocusLostToFallback,
) {
  const wasFocused = Boolean(
    host &&
      typeof document !== "undefined" &&
      host.contains(document.activeElement),
  );
  try {
    return fitTerminalHost(fitAddon, host);
  } finally {
    if (
      wasFocused &&
      term &&
      !host.contains(document.activeElement) &&
      isFocusLost() &&
      typeof term.focus === "function"
    ) {
      term.focus();
    }
  }
}

/**
 * xterm.js terminal driven by the WebSocket feed.
 * terminal_resize follows the visible fit always (viewport sync): read-only
 * terminals still publish their grid so the server-side PTY/vt100 screen stays
 * in step with the local viewport. terminal_input is gated strictly by the
 * global interactive switch and local terminal activation.
 */
export const Terminal = memo(function Terminal({ id, heightKey, rows, cols, label }) {
  const { t } = useI18n();
  const {
    interactive,
    sendTerminalInput,
    sendTerminalResize,
    connectionState,
    subscribeResizeAck,
  } = useTerminalIO();

  const hostRef = useRef(null);
  const shellRef = useRef(null);
  const termRef = useRef(null);
  const fitRef = useRef(null);
  const fitRafRef = useRef(0);
  const dragRef = useRef(null);
  const interactiveRef = useRef(interactive);
  const activeRef = useRef(false);
  const [active, setActive] = useState(false);
  const isTerminalActive = interactive && active;
  const sendInputRef = useRef(sendTerminalInput);
  const sendResizeRef = useRef(sendTerminalResize);
  const onDataDisposableRef = useRef(null);
  const lastSentSizeRef = useRef({ cols: 0, rows: 0 });
  /** In-flight resize awaiting its single result: dedupe commits only on ack. */
  const pendingResizeRef = useRef(null);
  const resizeTimerRef = useRef(0);
  /** Bounded auto-retry after an immediate resize send failure (see
   *  scheduleFit): the timer id plus how many consecutive retries ran. */
  const resizeRetryTimerRef = useRef(0);
  const resizeRetryCountRef = useRef(0);
  // Negative acks are distinct from immediate send failures. Keep a separate
  // budget so a server that consistently rejects resizes cannot cause retries
  // forever while successful WebSocket sends keep resetting the other counter.
  const resizeNegativeAckCountRef = useRef(0);
  const connectionStateRef = useRef(connectionState);
  // Height is scoped to the supervisor group, not the subagent session.
  const groupHeightKey = heightKey;

  interactiveRef.current = interactive;
  sendInputRef.current = sendTerminalInput;
  sendResizeRef.current = sendTerminalResize;
  connectionStateRef.current = connectionState;

  const [height, setHeight] = useState(() =>
    readTerminalHeight(groupHeightKey),
  );

  useEffect(() => {
    if (interactive) return;
    activeRef.current = false;
    setActive(false);
    if (hostRef.current?.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }, [interactive]);

  useEffect(() => {
    if (!isTerminalActive) return undefined;
    const onOutsidePointerDown = (event) => {
      const host = hostRef.current;
      if (host && !host.contains(event.target)) {
        activeRef.current = false;
        setActive(false);
        if (host.contains(document.activeElement)) {
          document.activeElement.blur();
        }
      }
    };
    document.addEventListener("pointerdown", onOutsidePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", onOutsidePointerDown, true);
    };
  }, [isTerminalActive]);

  const maybeSendResize = useCallback((term) => {
    if (!term) return;
    if (!canFitElement(hostRef.current)) return;
    const { cols: nextCols, rows: nextRows } = clampTerminalGrid(
      term.cols,
      term.rows,
    );
    const last = lastSentSizeRef.current;
    if (last.cols === nextCols && last.rows === nextRows) return;
    const pending = pendingResizeRef.current;
    if (pending?.cols === nextCols && pending?.rows === nextRows) return;
    const result = sendResizeRef.current(id, nextCols, nextRows);
    // Dedupe commits only when the server acks this exact id
    // (subscribeResizeAck), never on send success, so a lost ack keeps the
    // size retryable after failure or reconnect.
    if (result?.ok && typeof result.id === "string") {
      pendingResizeRef.current = {
        id: result.id,
        cols: nextCols,
        rows: nextRows,
      };
      if (resizeRetryTimerRef.current) {
        window.clearTimeout(resizeRetryTimerRef.current);
        resizeRetryTimerRef.current = 0;
      }
      resizeRetryCountRef.current = 0;
      return;
    }
    // Immediate send failed (offline / queue full / send threw). Retry once
    // through the existing scheduleFit flow after a bounded delay, but only
    // while connected (a disconnect clears the dedupe and re-publishes on
    // reconnect) and never more than RESIZE_RETRY_MAX times in a row, so a
    // persistent failure cannot turn into a timer storm.
    if (
      connectionStateRef.current === "connected" &&
      resizeRetryCountRef.current < RESIZE_RETRY_MAX &&
      !resizeRetryTimerRef.current
    ) {
      resizeRetryCountRef.current += 1;
      resizeRetryTimerRef.current = window.setTimeout(() => {
        resizeRetryTimerRef.current = 0;
        scheduleFitRef.current();
      }, RESIZE_RETRY_MS);
    }
  }, [id]);

  const scheduleFitRef = useRef(() => {});
  const scheduleFit = useCallback(() => {
    if (fitRafRef.current) {
      cancelAnimationFrame(fitRafRef.current);
    }
    fitRafRef.current = requestAnimationFrame(() => {
      fitRafRef.current = 0;
      const host = hostRef.current;
      const term = termRef.current;
      const fitted = fitWithFocusPreservation(fitRef.current, host, term);
      if (!fitted || !term) return;
      if (resizeTimerRef.current) {
        window.clearTimeout(resizeTimerRef.current);
      }
      resizeTimerRef.current = window.setTimeout(() => {
        resizeTimerRef.current = 0;
        maybeSendResize(term);
      }, RESIZE_DEBOUNCE_MS);
    });
  }, [maybeSendResize]);
  scheduleFitRef.current = scheduleFit;

  const applyHeight = useCallback(
    (next) => {
      // Persists + notifies same-group terminals; always update local height.
      setHeight(writeTerminalHeight(groupHeightKey, next));
    },
    [groupHeightKey],
  );

  useEffect(() => {
    setHeight(readTerminalHeight(groupHeightKey));
    return subscribeTerminalHeight(groupHeightKey, setHeight);
  }, [groupHeightKey]);

  useEffect(() => {
    lastSentSizeRef.current = { cols: 0, rows: 0 };
  }, [id]);

  // Mount xterm once per session id.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    const term = new XTerm({
      disableStdin: true,
      cursorBlink: false,
      convertEol: false,
      scrollback: 5000,
      fontFamily: TERMINAL_FONT_FAMILY,
      fontSize: 13,
      lineHeight: 1,
      theme: readTerminalTheme(),
      rows: safeRows(rows),
      cols: safeCols(cols),
      allowProposedApi: false,
    });

    if (typeof term.attachCustomWheelEventHandler === "function") {
      term.attachCustomWheelEventHandler(() =>
        Boolean(interactiveRef.current && activeRef.current),
      );
    }

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(host);
    termRef.current = term;
    fitRef.current = fitAddon;

    const writeQueue = createTerminalWriteQueue(term, {
      isFocused: () =>
        Boolean(
          typeof document !== "undefined" &&
            host.contains(document.activeElement),
        ),
      containsTarget: (target) => Boolean(target && host.contains(target)),
    });
    const unsubscribe = subscribeTerminal(id, (entry) => {
      writeQueue.enqueue(entry);
    });

    const runFit = () => {
      fitWithFocusPreservation(fitAddon, host, term);
    };
    runFit();
    scheduleFit();

    let resizeObserver = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        scheduleFit();
      });
      resizeObserver.observe(host);
    }

    const onWindowResize = () => {
      setHeight((current) => clampTerminalHeight(current));
      scheduleFit();
    };
    window.addEventListener("resize", onWindowResize);

    return () => {
      unsubscribe();
      writeQueue.dispose();
      window.removeEventListener("resize", onWindowResize);
      if (resizeObserver) resizeObserver.disconnect();
      if (fitRafRef.current) {
        cancelAnimationFrame(fitRafRef.current);
        fitRafRef.current = 0;
      }
      if (resizeTimerRef.current) {
        window.clearTimeout(resizeTimerRef.current);
        resizeTimerRef.current = 0;
      }
      if (resizeRetryTimerRef.current) {
        window.clearTimeout(resizeRetryTimerRef.current);
        resizeRetryTimerRef.current = 0;
      }
      resizeRetryCountRef.current = 0;
      resizeNegativeAckCountRef.current = 0;
      if (onDataDisposableRef.current) {
        try {
          onDataDisposableRef.current.dispose();
        } catch {
          /* ignore */
        }
        onDataDisposableRef.current = null;
      }
      fitRef.current = null;
      termRef.current = null;
      try {
        fitAddon.dispose();
      } catch {
        /* ignore */
      }
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional mount-per-id
  }, [id, scheduleFit]);

  // Toggle stdin + onData without rebuilding Terminal.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return undefined;

    if (onDataDisposableRef.current) {
      try {
        onDataDisposableRef.current.dispose();
      } catch {
        /* ignore */
      }
      onDataDisposableRef.current = null;
    }

    term.options.disableStdin = !isTerminalActive;
    term.options.cursorBlink = isTerminalActive;

    if (!isTerminalActive) {
      return undefined;
    }

    const disposable = term.onData((data) => {
      // Never buffer: if mode flipped off mid-event, drop immediately.
      if (!interactiveRef.current || !activeRef.current) return;
      // One terminal_input per event/paste (no chunking): an oversized input
      // is rejected whole by sendTerminalInput before any byte is sent.
      const dataBase64 = encodeUtf8ToBase64(data);
      if (!dataBase64) return;
      sendInputRef.current(id, dataBase64);
    });
    onDataDisposableRef.current = disposable;

    return () => {
      if (onDataDisposableRef.current === disposable) {
        try {
          disposable.dispose();
        } catch {
          /* ignore */
        }
        onDataDisposableRef.current = null;
      }
    };
  }, [id, isTerminalActive]);

  // Commit resize dedupe only when the server acks this terminal's exact
  // pending resize id; a lost ack (disconnect) leaves it retryable.
  useEffect(() => {
    const unsubscribe = subscribeResizeAck((ackSession, ackId, ok) => {
      const pending = pendingResizeRef.current;
      if (!pending) return;
      if (ackSession !== id || ackId !== pending.id) return;
      pendingResizeRef.current = null;
      if (ok) {
        lastSentSizeRef.current = { cols: pending.cols, rows: pending.rows };
        resizeNegativeAckCountRef.current = 0;
        return;
      }
      if (resizeNegativeAckCountRef.current >= RESIZE_RETRY_MAX) return;
      resizeNegativeAckCountRef.current += 1;
      scheduleFit();
    });
    return unsubscribe;
  }, [id, scheduleFit, subscribeResizeAck]);

  // Any Keyboard & Mouse mode transition invalidates the previous PTY-size claim.
  // Turning the mode back on schedules a fresh idempotent resize; turning it
  // off just clears the claim — the next fit still re-publishes the size.
  const previousInteractiveRef = useRef(interactive);
  useEffect(() => {
    const previous = previousInteractiveRef.current;
    previousInteractiveRef.current = interactive;
    if (previous === interactive) return;
    lastSentSizeRef.current = { cols: 0, rows: 0 };
    pendingResizeRef.current = null;
    resizeNegativeAckCountRef.current = 0;
    if (interactive) scheduleFit();
  }, [interactive, scheduleFit]);

  // Resize is idempotent: after failure or disconnect the dedupe is cleared so
  // the visible size is re-published after reconnect. Input is never replayed.
  const previousConnectionRef = useRef(connectionState);
  useEffect(() => {
    const previous = previousConnectionRef.current;
    previousConnectionRef.current = connectionState;
    if (previous === "connected" && connectionState !== "connected") {
      lastSentSizeRef.current = { cols: 0, rows: 0 };
      pendingResizeRef.current = null;
      // Stop any in-flight auto-retry; the reconnect path re-publishes.
      if (resizeRetryTimerRef.current) {
        window.clearTimeout(resizeRetryTimerRef.current);
        resizeRetryTimerRef.current = 0;
      }
      resizeRetryCountRef.current = 0;
      resizeNegativeAckCountRef.current = 0;
    }
    if (connectionState === "connected" && previous !== "connected") {
      resizeRetryCountRef.current = 0;
      resizeNegativeAckCountRef.current = 0;
      scheduleFit();
    }
  }, [connectionState, scheduleFit]);

  useEffect(() => {
    scheduleFit();
  }, [height, scheduleFit]);

  useEffect(() => {
    const applyTheme = () => {
      const term = termRef.current;
      if (!term) return;
      term.options.theme = readTerminalTheme();
    };

    applyTheme();
    const root = document.documentElement;
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (
          mutation.type === "attributes" &&
          (mutation.attributeName === "data-resolved-theme" ||
            mutation.attributeName === "data-theme")
        ) {
          applyTheme();
          break;
        }
      }
    });
    observer.observe(root, {
      attributes: true,
      attributeFilter: ["data-resolved-theme", "data-theme"],
    });
    return () => observer.disconnect();
  }, [id]);

  useEffect(() => {
    return () => {
      const drag = dragRef.current;
      if (!drag) return;
      window.removeEventListener("pointermove", drag.onMove);
      window.removeEventListener("pointerup", drag.onUp);
      window.removeEventListener("pointercancel", drag.onUp);
      dragRef.current = null;
    };
  }, []);

  const onResizePointerDown = (event) => {
    if (event.button != null && event.button !== 0) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = height;
    const onMove = (moveEvent) => {
      const delta = moveEvent.clientY - startY;
      applyHeight(startHeight + delta);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      dragRef.current = null;
      scheduleFit();
    };
    dragRef.current = { onMove, onUp };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const onResizeKeyDown = (event) => {
    if (event.key === "ArrowUp") {
      event.preventDefault();
      applyHeight(height - RESIZE_STEP_PX);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      applyHeight(height + RESIZE_STEP_PX);
    } else if (event.key === "Home") {
      event.preventDefault();
      applyHeight(TERMINAL_HEIGHT_MIN);
    } else if (event.key === "End") {
      event.preventDefault();
      applyHeight(maxTerminalHeight());
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      applyHeight(TERMINAL_HEIGHT_DEFAULT);
    }
  };

  const maxHeight = maxTerminalHeight();
  const ptyLabel = `${safeCols(cols)}×${safeRows(rows)}`;
  const headerLabel = !interactive
    ? t("terminal.header")
    : active
      ? t("terminal.headerActive")
      : t("terminal.headerInteractive");

  return (
    <div
      ref={shellRef}
      className="terminal-shell"
      data-terminal={id}
      data-terminal-active={isTerminalActive ? "true" : "false"}
      data-readonly={isTerminalActive ? "false" : "true"}
      data-interactive={interactive ? "on" : "off"}
      data-terminal-height={height}
    >
      <div
        className="terminal-header"
        data-terminal-header="true"
      >
        <span className="subheader terminal-label">
          {headerLabel}
        </span>
        <span className="terminal-grid-label text-secondary">
          {ptyLabel}
          {connectionState !== "connected" && interactive
            ? ` · ${t("interactive.unavailableShort")}`
            : ""}
        </span>
      </div>
      <div
        ref={hostRef}
        className="terminal-xterm"
        style={{
          fontFamily: TERMINAL_FONT_FAMILY,
          height: `${height}px`,
          minHeight: `${TERMINAL_HEIGHT_MIN}px`,
          maxHeight: `${maxHeight}px`,
        }}
        role="log"
        aria-label={label || t("terminal.aria", { id })}
        aria-live="off"
        tabIndex={interactive ? 0 : -1}
        data-terminal-host="true"
        onPointerDown={(event) => {
          if (
            !interactiveRef.current ||
            (event.button != null && event.button !== 0)
          ) return;
          activeRef.current = true;
          setActive(true);
          termRef.current?.focus();
        }}
        onFocus={() => {
          if (!interactiveRef.current) return;
          activeRef.current = true;
          setActive(true);
          if (document.activeElement === hostRef.current) {
            termRef.current?.focus();
          }
        }}
        onBlur={(event) => {
          // reset()/fit() can transiently blur to body; preserve #74 restoration.
          if (
            event.relatedTarget &&
            hostRef.current &&
            !hostRef.current.contains(event.relatedTarget)
          ) {
            activeRef.current = false;
            setActive(false);
          }
        }}
      />
      <div
        className="terminal-resize-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t("terminal.resizeAria")}
        aria-valuemin={TERMINAL_HEIGHT_MIN}
        aria-valuemax={maxHeight}
        aria-valuenow={height}
        aria-valuetext={t("terminal.resizeValue", { height })}
        title={t("terminal.resizeTitle")}
        tabIndex={0}
        data-terminal-resize="true"
        onPointerDown={onResizePointerDown}
        onKeyDown={onResizeKeyDown}
      >
        <span
          className="terminal-resize-grip"
          aria-hidden="true"
        />
        <span className="visually-hidden">{t("terminal.resizeHint")}</span>
      </div>
    </div>
  );
});

export {
  TERMINAL_HEIGHT_DEFAULT,
  TERMINAL_HEIGHT_MIN,
  clampTerminalHeight,
  maxTerminalHeight,
} from "../utils/terminalHeight.js";
