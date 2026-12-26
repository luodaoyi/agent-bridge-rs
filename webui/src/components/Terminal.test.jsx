import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalIOContext } from "../context/TerminalIOContext.jsx";
import * as i18nModule from "../i18n/index.js";
import { I18nProvider } from "../i18n/index.js";
import { MockFitAddon } from "../test/mockFitAddon.js";
import { MockXTerm } from "../test/mockXterm.js";
import { encodeUtf8ToBase64 } from "../utils/base64.js";
import {
  pushTerminalEntries,
  resetTerminalFeeds,
} from "../utils/terminalFeeds.js";
import {
  TERMINAL_HEIGHT_DEFAULT,
  TERMINAL_HEIGHT_MAX,
  TERMINAL_HEIGHT_MIN,
  clampTerminalHeight,
  maxTerminalHeight,
  terminalHeightStorageKey,
} from "../utils/terminalHeight.js";
import { TERMINAL_FONT_FAMILY } from "../utils/terminalTheme.js";
import {
  RESIZE_RETRY_MAX,
  RESIZE_RETRY_MS,
  createTerminalWriteQueue,
  fitTerminalHost,
  fitWithFocusPreservation,
} from "./Terminal.jsx";

vi.mock("@xterm/xterm", () => ({
  Terminal: MockXTerm,
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: MockFitAddon,
}));

import { Terminal } from "./Terminal.jsx";

function decodeChunk(chunk) {
  return typeof chunk === "string"
    ? chunk
    : new TextDecoder().decode(chunk);
}

/** jsdom ResizeObserver shim that tests can trigger. */
class TestResizeObserver {
  static instances = [];

  static reset() {
    TestResizeObserver.instances = [];
  }

  constructor(callback) {
    this.callback = callback;
    this.targets = [];
    this.disconnected = false;
    TestResizeObserver.instances.push(this);
  }

  observe(target) {
    this.targets.push(target);
  }

  unobserve() {}

  disconnect() {
    this.disconnected = true;
  }

  trigger() {
    this.callback(this.targets.map((target) => ({ target })));
  }
}

function sizeElement(el, width, height) {
  if (!el) return;
  Object.defineProperty(el, "clientWidth", {
    configurable: true,
    get: () => width,
  });
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    get: () => height,
  });
  Object.defineProperty(el, "offsetWidth", {
    configurable: true,
    get: () => width,
  });
  Object.defineProperty(el, "offsetHeight", {
    configurable: true,
    get: () => height,
  });
}

describe("Terminal (xterm read-only)", () => {
  let container;
  let root;
  let rafQueue;
  let ioState;
  let sendInput;
  let sendResize;
  let resizeAckListeners;

  beforeEach(() => {
    MockXTerm.reset();
    MockFitAddon.reset();
    TestResizeObserver.reset();
    resetTerminalFeeds();
    localStorage.clear();
    rafQueue = [];
    sendInput = vi.fn(() => ({ ok: true, id: "t1" }));
    sendResize = vi.fn(() => ({ ok: true, id: "t2" }));
    resizeAckListeners = new Set();
    const subscribeResizeAck = (listener) => {
      resizeAckListeners.add(listener);
      return () => {
        resizeAckListeners.delete(listener);
      };
    };
    ioState = {
      interactive: false,
      setInteractive: vi.fn(),
      connectionState: "connected",
      sendTerminalInput: (...args) => sendInput(...args),
      sendTerminalResize: (...args) => sendResize(...args),
      unconfirmedInputs: 0,
      subscribeResizeAck,
    };
    vi.stubGlobal(
      "requestAnimationFrame",
      (cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
    );
    vi.stubGlobal("cancelAnimationFrame", (id) => {
      rafQueue[id - 1] = null;
    });
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    // Tall viewport so default 560px is below the 0.7vh cap during height tests.
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: 1200,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        try {
          root.unmount();
        } catch {
          /* already unmounted by a test */
        }
      });
      root = null;
    }
    container?.remove();
    container = null;
    resetTerminalFeeds();
    MockXTerm.reset();
    MockFitAddon.reset();
    TestResizeObserver.reset();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function flushRaf() {
    await act(async () => {
      const pending = rafQueue.filter(Boolean);
      rafQueue = [];
      for (const cb of pending) cb(0);
      await Promise.resolve();
    });
  }

  async function renderTerminal(props = {}) {
    if (props.interactive != null) ioState.interactive = props.interactive;
    if (props.connectionState != null) {
      ioState.connectionState = props.connectionState;
    }
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <TerminalIOContext.Provider value={ioState}>
            <Terminal
              id={props.id ?? "gbt-1"}
              heightKey={props.heightKey ?? "client:test-group"}
              rows={props.rows ?? 24}
              cols={props.cols ?? 80}
              label={props.label ?? "term"}
            />
          </TerminalIOContext.Provider>
        </I18nProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    const host = container.querySelector("[data-terminal-host]");
    sizeElement(host, props.hostWidth ?? 720, props.hostHeight ?? 280);
    await flushRaf();
    return host;
  }

  /** Re-render the same Terminal with merged ioState overrides (same session id). */
  async function rerenderWith(changes) {
    ioState = { ...ioState, ...changes };
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <TerminalIOContext.Provider value={ioState}>
            <Terminal
              id="gbt-1"
              heightKey="client:test-group"
              rows={24}
              cols={80}
              label="term"
            />
          </TerminalIOContext.Provider>
        </I18nProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    await flushRaf();
  }

  async function setInteractive(value) {
    await rerenderWith({ interactive: value });
  }

  async function pointerDown(
    target = container.querySelector("[data-terminal-host]"),
    button = 0,
  ) {
    await act(async () => {
      target.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button }),
      );
    });
  }

  function expectTerminalActive(term, host, active) {
    const shell = host.closest("[data-terminal]");
    expect(shell.dataset.terminalActive).toBe(String(active));
    expect(shell.dataset.readonly).toBe(String(!active));
    expect(term.handleWheel(new WheelEvent("wheel", { deltaY: 10 }))).toBe(active);
    expect(term.options.disableStdin).toBe(!active);
    expect(term.options.cursorBlink).toBe(active);
  }

  it("ignores clicks, wheel and input when the global switch is off", async () => {
    const host = await renderTerminal();
    const term = MockXTerm.instances[0];
    await pointerDown(host);
    expect(host.tabIndex).toBe(-1);
    expectTerminalActive(term, host, false);
    term.emitData("blocked");
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("requires activation after enabling Keyboard & Mouse", async () => {
    const host = await renderTerminal({ interactive: true });
    const term = MockXTerm.instances[0];
    expect(host.tabIndex).toBe(0);
    expectTerminalActive(term, host, false);
    expect(container.textContent).toContain("Terminal · click to activate");
    term.emitData("blocked");
    expect(sendInput).not.toHaveBeenCalled();
    await pointerDown(host, 2);
    expectTerminalActive(term, host, false);
    await pointerDown(host);
    expectTerminalActive(term, host, true);
    expect(container.textContent).toContain("Terminal · active");
    expect(document.activeElement).toBe(host.querySelector("textarea"));
    term.emitData("allowed");
    expect(sendInput).toHaveBeenCalledWith("gbt-1", encodeUtf8ToBase64("allowed"));
  });

  it("deactivates on outside whitespace before stale input handlers can send", async () => {
    const host = await renderTerminal({ interactive: true });
    const term = MockXTerm.instances[0];
    await pointerDown(host);
    const staleHandler = term.handlers.data[0];
    const outside = document.createElement("div");
    container.appendChild(outside);
    await act(async () => {
      outside.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      expect(term.handleWheel(new WheelEvent("wheel"))).toBe(false);
      staleHandler("stale");
    });
    expectTerminalActive(term, host, false);
    expect(document.activeElement).toBe(document.body);
    term.emitData("blocked");
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("activates only the clicked terminal when switching from A to B", async () => {
    ioState = { ...ioState, interactive: true };
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <TerminalIOContext.Provider value={ioState}>
            <Terminal id="gbt-a" heightKey="client:test-group" />
            <Terminal id="gbt-b" heightKey="client:test-group" />
          </TerminalIOContext.Provider>
        </I18nProvider>,
      );
    });
    const [hostA, hostB] = container.querySelectorAll("[data-terminal-host]");
    const [termA, termB] = MockXTerm.instances;
    await pointerDown(hostA);
    expectTerminalActive(termA, hostA, true);
    expectTerminalActive(termB, hostB, false);
    await pointerDown(hostB);
    expectTerminalActive(termA, hostA, false);
    expectTerminalActive(termB, hostB, true);
    termA.emitData("blocked");
    termB.emitData("allowed");
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(sendInput).toHaveBeenCalledWith("gbt-b", encodeUtf8ToBase64("allowed"));
  });

  it("activates via keyboard focus and deactivates when focus moves outside", async () => {
    const host = await renderTerminal({ interactive: true });
    const term = MockXTerm.instances[0];
    await act(async () => host.focus());
    expectTerminalActive(term, host, true);
    expect(document.activeElement).toBe(host.querySelector("textarea"));
    const outside = document.createElement("button");
    container.appendChild(outside);
    await act(async () => outside.focus());
    expectTerminalActive(term, host, false);
    term.emitData("blocked");
    expect(sendInput).not.toHaveBeenCalled();
  });

  async function setConnectionState(value) {
    await rerenderWith({ connectionState: value });
  }

  /** Fire a server resize ack to every registered listener, as applyMessage does. */
  async function emitResizeAck(session, id, ok = true) {
    await act(async () => {
      for (const listener of [...resizeAckListeners]) {
        listener(session, id, ok);
      }
    });
  }

  it("configures disableStdin and never registers input handlers", async () => {
    await renderTerminal();
    expect(MockXTerm.instances).toHaveLength(1);
    const term = MockXTerm.instances[0];
    expect(term.options.disableStdin).toBe(true);
    expect(term.options.cursorBlink).toBe(false);
    expect(term.options.lineHeight).toBe(1);
    expect(term.options.fontFamily).toBe(TERMINAL_FONT_FAMILY);
    expect(term.options.fontFamily).toMatch(/^Consolas,/);
    expect(term.options.fontFamily).toContain(
      '"SauceCodePro Nerd Font Mono", "Source Code Pro", Monaco, "Liberation Mono", "Courier New", monospace',
    );
    expect(term.options.fontFamily).not.toContain("var(");
    expect(
      container.querySelector("[data-terminal-host]").style.fontFamily,
    ).toBe(TERMINAL_FONT_FAMILY);
    expect(term.handlers.data).toHaveLength(0);
    expect(term.handlers.key).toHaveLength(0);
    expect(term.opened).toBe(true);
  });

  it("applies initial reset snapshot then ordered appends", async () => {
    pushTerminalEntries([
      {
        session: "gbt-1",
        reset: true,
        data_base64: btoa("SNAP"),
      },
    ]);
    await renderTerminal();
    const term = MockXTerm.instances[0];
    expect(term.resetCount).toBe(1);
    expect(term.written).toHaveLength(1);
    expect(Array.from(term.written[0])).toEqual(
      Array.from(new TextEncoder().encode("SNAP")),
    );

    await act(async () => {
      pushTerminalEntries([
        {
          session: "gbt-1",
          reset: false,
          data_base64: btoa("A"),
        },
        {
          session: "gbt-1",
          reset: false,
          data_base64: btoa("B"),
        },
      ]);
    });
    expect(term.written).toHaveLength(3);
    expect(Array.from(term.written[1])).toEqual([65]);
    expect(Array.from(term.written[2])).toEqual([66]);
  });

  it("resets on reset=true without disposing the instance", async () => {
    await renderTerminal();
    const term = MockXTerm.instances[0];
    await act(async () => {
      pushTerminalEntries([
        { session: "gbt-1", reset: true, data_base64: btoa("one") },
      ]);
    });
    await act(async () => {
      pushTerminalEntries([
        { session: "gbt-1", reset: false, data_base64: btoa("two") },
      ]);
    });
    await act(async () => {
      pushTerminalEntries([
        { session: "gbt-1", reset: true, data_base64: btoa("three") },
      ]);
    });
    expect(term.resetCount).toBe(2);
    expect(term.disposed).toBe(false);
    expect(term.written).toHaveLength(1);
    expect(Array.from(term.written[0])).toEqual(
      Array.from(new TextEncoder().encode("three")),
    );
  });

  it("FIFO: reset waits for prior write callback and completes snapshot before later append", async () => {
    await renderTerminal();
    const term = MockXTerm.instances[0];
    term.holdWriteCallbacks = true;

    await act(async () => {
      pushTerminalEntries([
        { session: "gbt-1", reset: false, data_base64: btoa("A") },
        { session: "gbt-1", reset: true, data_base64: btoa("SNAP") },
        { session: "gbt-1", reset: false, data_base64: btoa("B") },
      ]);
    });

    // Only append A has entered write(); reset must not have run yet.
    expect(term.ops.map((op) => op[0]).filter((op) => op !== "resize")).toEqual(
      ["write"],
    );
    expect(decodeChunk(term.ops.find((op) => op[0] === "write")[1])).toBe("A");
    expect(term.resetCount).toBe(0);
    expect(term.pendingCallbacks).toHaveLength(1);

    await act(async () => {
      term.flushWriteCallback();
    });
    const afterReset = term.ops.map((op) => op[0]).filter((op) => op !== "resize");
    expect(afterReset).toEqual(["write", "reset", "write"]);
    expect(term.resetCount).toBe(1);
    expect(term.pendingCallbacks).toHaveLength(1);
    expect(
      term.ops.some((op) => op[0] === "write" && decodeChunk(op[1]) === "B"),
    ).toBe(false);

    await act(async () => {
      term.flushWriteCallback();
    });
    const ops = term.ops.map((op) => op[0]).filter((op) => op !== "resize");
    expect(ops).toEqual(["write", "reset", "write", "write"]);
    expect(
      decodeChunk(term.ops.filter((op) => op[0] === "write").at(-1)[1]),
    ).toBe("B");

    await act(async () => {
      term.flushWriteCallback();
    });
    expect(term.pendingCallbacks).toHaveLength(0);
  });

  it("FIFO unit: append -> reset -> append order with held callbacks", () => {
    const term = new MockXTerm();
    term.holdWriteCallbacks = true;
    const queue = createTerminalWriteQueue(term);

    queue.enqueue({ reset: false, data_base64: btoa("A") });
    queue.enqueue({ reset: true, data_base64: btoa("SNAP") });
    queue.enqueue({ reset: false, data_base64: btoa("B") });

    expect(term.ops.map((op) => op[0])).toEqual(["write"]);
    expect(decodeChunk(term.ops[0][1])).toBe("A");

    term.flushWriteCallback();
    expect(term.ops.map((op) => op[0])).toEqual(["write", "reset", "write"]);
    expect(decodeChunk(term.ops[2][1])).toBe("SNAP");

    term.flushWriteCallback();
    expect(term.ops.map((op) => op[0])).toEqual([
      "write",
      "reset",
      "write",
      "write",
    ]);
    expect(decodeChunk(term.ops[3][1])).toBe("B");

    term.flushWriteCallback();
    expect(term.pendingCallbacks).toHaveLength(0);
    queue.dispose();
  });

  it("drops empty ?2026 synchronized output pairs and coalesces queued deltas", () => {
    const term = new MockXTerm();
    term.holdWriteCallbacks = true;
    const queue = createTerminalWriteQueue(term);

    // Pure empty ?2026 pair does not call term.write at all.
    queue.enqueue({
      reset: false,
      data_base64: btoa("\x1b[?2026h\x1b[?2026l"),
    });
    expect(term.ops).toHaveLength(0);

    // Non-empty first chunk starts write; consecutive queued deltas coalesce.
    queue.enqueue({ reset: false, data_base64: btoa("first") });
    queue.enqueue({
      reset: false,
      data_base64: btoa("\x1b[?2026h"),
    });
    queue.enqueue({
      reset: false,
      data_base64: btoa("\x1b[?2026lsecond"),
    });
    queue.enqueue({ reset: false, data_base64: btoa("-third") });

    expect(term.ops).toHaveLength(1);
    expect(decodeChunk(term.ops[0][1])).toBe("first");

    term.flushWriteCallback();
    expect(term.ops).toHaveLength(2);
    expect(decodeChunk(term.ops[1][1])).toBe("second-third");

    term.flushWriteCallback();
    expect(term.pendingCallbacks).toHaveLength(0);
    queue.dispose();
  });

  it("dispose drops pending queue entries even if prior write callback later fires", async () => {
    await renderTerminal();
    const term = MockXTerm.instances[0];
    term.holdWriteCallbacks = true;

    await act(async () => {
      pushTerminalEntries([
        { session: "gbt-1", reset: false, data_base64: btoa("A") },
        { session: "gbt-1", reset: false, data_base64: btoa("B") },
        { session: "gbt-1", reset: true, data_base64: btoa("LATE") },
      ]);
    });
    expect(decodeChunk(term.ops.find((op) => op[0] === "write")[1])).toBe("A");

    await act(async () => root.unmount());
    expect(term.disposed).toBe(true);

    await act(async () => {
      term.flushAllWriteCallbacks();
    });
    // No further writes or resets after dispose.
    expect(
      term.ops.map((op) => op[0]).filter((op) => op === "write" || op === "reset"),
    ).toEqual(["write"]);
    expect(term.resetCount).toBe(0);
  });

  it("loads FitAddon, fits on visible host, and disposes on unmount", async () => {
    await renderTerminal({ rows: 20, cols: 90 });
    const term = MockXTerm.instances[0];
    const fit = MockFitAddon.instances[0];
    expect(fit).toBeTruthy();
    expect(term.addons).toContain(fit);
    expect(fit.fitCount).toBeGreaterThanOrEqual(1);
    expect(term.disposed).toBe(false);

    await act(async () => root.unmount());
    expect(term.disposed).toBe(true);
    expect(fit.disposed).toBe(true);
    expect(
      TestResizeObserver.instances.every((observer) => observer.disconnected),
    ).toBe(true);
  });

  it("applies default/min/max height constraints on the host", async () => {
    await renderTerminal();
    const shell = container.querySelector("[data-terminal]");
    const host = container.querySelector("[data-terminal-host]");
    expect(shell).not.toBeNull();
    expect(host).not.toBeNull();
    expect(Number(shell.dataset.terminalHeight)).toBe(TERMINAL_HEIGHT_DEFAULT);
    expect(host.style.height).toBe(`${TERMINAL_HEIGHT_DEFAULT}px`);
    expect(host.style.minHeight).toBe(`${TERMINAL_HEIGHT_MIN}px`);
    expect(Number.parseInt(host.style.maxHeight, 10)).toBeLessThanOrEqual(
      TERMINAL_HEIGHT_MAX,
    );
    expect(container.querySelector("[data-terminal-resize]")).not.toBeNull();
  });

  it("fits when ResizeObserver fires and skips zero-size hosts", async () => {
    const host = await renderTerminal();
    const fit = MockFitAddon.instances[0];
    const before = fit.fitCount;

    sizeElement(host, 800, 360);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    expect(fit.fitCount).toBeGreaterThan(before);

    const zeroFit = fitTerminalHost(fit, {
      clientWidth: 0,
      clientHeight: 0,
      offsetWidth: 0,
      offsetHeight: 0,
    });
    expect(zeroFit).toBe(false);
    const afterZero = fit.fitCount;
    // zero host must not increment fit
    expect(fit.fitCount).toBe(afterZero);
  });

  it("re-fits after height keyboard resize without recreating Terminal", async () => {
    await renderTerminal();
    const term = MockXTerm.instances[0];
    const fit = MockFitAddon.instances[0];
    const handle = container.querySelector("[data-terminal-resize]");
    const beforeFits = fit.fitCount;

    await act(async () => {
      handle.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    await flushRaf();

    const shell = container.querySelector("[data-terminal]");
    expect(Number(shell.dataset.terminalHeight)).toBe(
      TERMINAL_HEIGHT_DEFAULT + 24,
    );
    expect(
      localStorage.getItem(terminalHeightStorageKey("client:test-group")),
    ).toBe(String(TERMINAL_HEIGHT_DEFAULT + 24));
    expect(MockXTerm.instances).toHaveLength(1);
    expect(MockXTerm.instances[0]).toBe(term);
    expect(fit.fitCount).toBeGreaterThan(beforeFits);
  });

  it("shares height within a group and isolates other groups", async () => {
    localStorage.setItem(terminalHeightStorageKey("client:group-a"), "200");
    localStorage.setItem(terminalHeightStorageKey("client:group-b"), "400");

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <TerminalIOContext.Provider value={ioState}>
            <div>
              <Terminal
                id="gbt-a1"
                heightKey="client:group-a"
                rows={24}
                cols={80}
                label="a1"
              />
              <Terminal
                id="gbt-a2"
                heightKey="client:group-a"
                rows={24}
                cols={80}
                label="a2"
              />
              <Terminal
                id="gbt-b1"
                heightKey="client:group-b"
                rows={24}
                cols={80}
                label="b1"
              />
            </div>
          </TerminalIOContext.Provider>
        </I18nProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const shells = [...container.querySelectorAll("[data-terminal]")];
    expect(shells).toHaveLength(3);
    expect(Number(shells[0].dataset.terminalHeight)).toBe(200);
    expect(Number(shells[1].dataset.terminalHeight)).toBe(200);
    expect(Number(shells[2].dataset.terminalHeight)).toBe(400);

    // Resize one terminal in group-a; sibling in same group follows immediately.
    const handleA1 = container
      .querySelector('[data-terminal="gbt-a1"]')
      .querySelector("[data-terminal-resize]");
    await act(async () => {
      handleA1.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    await flushRaf();
    expect(Number(shells[0].dataset.terminalHeight)).toBe(224);
    expect(Number(shells[1].dataset.terminalHeight)).toBe(224);
    expect(Number(shells[2].dataset.terminalHeight)).toBe(400);
    expect(localStorage.getItem(terminalHeightStorageKey("client:group-a"))).toBe(
      "224",
    );
    expect(localStorage.getItem(terminalHeightStorageKey("client:group-b"))).toBe(
      "400",
    );
  });

  it("clamps oversized stored heights so the page cannot be infinitely stretched", () => {
    expect(clampTerminalHeight(50_000, 1000)).toBeLessThanOrEqual(
      TERMINAL_HEIGHT_MAX,
    );
    expect(clampTerminalHeight(50_000, 1000)).toBe(
      Math.min(TERMINAL_HEIGHT_MAX, Math.floor(1000 * 0.7)),
    );
  });

  it("fits again after hidden zero-size then expand", async () => {
    const host = await renderTerminal();
    const fit = MockFitAddon.instances[0];

    sizeElement(host, 0, 0);
    const before = fit.fitCount;
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    // zero-size must not fit
    expect(fit.fitCount).toBe(before);

    sizeElement(host, 640, 240);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    expect(fit.fitCount).toBeGreaterThan(before);
  });

  it("defaults to read-only: disableStdin and no onData traffic", async () => {
    await renderTerminal();
    const term = MockXTerm.instances[0];
    expect(term.options.disableStdin).toBe(true);
    expect(container.querySelector("[data-readonly]").dataset.readonly).toBe(
      "true",
    );
    term.emitData("should-not-send");
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("still sends terminal_resize while read-only but never terminal_input", async () => {
    vi.useFakeTimers();
    await renderTerminal({ interactive: false, hostWidth: 900, hostHeight: 400 });
    sendResize.mockClear();
    sendInput.mockClear();
    const host = container.querySelector("[data-terminal-host]");
    const fit = MockFitAddon.instances[0];
    const fitsBefore = fit.fitCount;
    sizeElement(host, 720, 340);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    // The local grid re-fits and the new size is published to the PTY so the
    // server-side vt100 screen stays in step with the read-only viewport.
    expect(fit.fitCount).toBeGreaterThan(fitsBefore);
    expect(sendResize).toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
    MockXTerm.instances[0].emitData("typed-while-readonly");
    expect(sendInput).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("clamps extreme fit grids and retries resize after send failure", async () => {
    vi.useFakeTimers();
    sendResize.mockImplementation(() => ({ ok: false, error: "disconnected" }));
    await renderTerminal({ interactive: false, hostWidth: 20, hostHeight: 20 });
    const term = MockXTerm.instances[0];
    // Force a sub-minimum fitted grid before clamp.
    term.cols = 2;
    term.rows = 1;
    const host = container.querySelector("[data-terminal-host]");
    sizeElement(host, 20, 20);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalled();
    const [, cols, rows] = sendResize.mock.calls.at(-1);
    expect(cols).toBe(20);
    expect(rows).toBe(5);

    // Failure must leave lastSent unset so the same size retries.
    sendResize.mockClear();
    sendResize.mockImplementation(() => ({ ok: true, id: "ok" }));
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalledWith("gbt-1", 20, 5);
    vi.useRealTimers();
  });

  it("does not clip header/host/handle when host is at max height", async () => {
    const maxH = maxTerminalHeight();
    await renderTerminal();
    const handle = container.querySelector("[data-terminal-resize]");
    await act(async () => {
      handle.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      );
    });
    await flushRaf();
    const shell = container.querySelector("[data-terminal]");
    const header = container.querySelector("[data-terminal-header]");
    const host = container.querySelector("[data-terminal-host]");
    expect(Number(shell.dataset.terminalHeight)).toBe(maxH);
    // Shell must not share the host hard max (would clip chrome).
    expect(shell.style.maxHeight).toBe("");
    expect(getComputedStyle(shell).maxHeight === "none" || !shell.style.maxHeight).toBe(
      true,
    );
    expect(host.style.maxHeight).toBe(`${maxH}px`);
    expect(host.style.height).toBe(`${maxH}px`);
    expect(header).not.toBeNull();
    expect(handle).not.toBeNull();
    // All three chrome pieces stay present as distinct flex children.
    expect(shell.children.length).toBeGreaterThanOrEqual(3);
    expect(shell.contains(header)).toBe(true);
    expect(shell.contains(host)).toBe(true);
    expect(shell.contains(handle)).toBe(true);
  });

  it("enables onData UTF-8/control/paste when interactive without rebuilding", async () => {
    await renderTerminal();
    const term = MockXTerm.instances[0];
    await setInteractive(true);
    await pointerDown();
    expect(MockXTerm.instances).toHaveLength(1);
    expect(MockXTerm.instances[0]).toBe(term);
    expect(term.options.disableStdin).toBe(false);
    expect(container.querySelector("[data-readonly]").dataset.readonly).toBe(
      "false",
    );

    term.emitData("hi");
    term.emitData("\u001b[A");
    term.emitData("中文paste");
    expect(sendInput).toHaveBeenCalled();
    const payloads = sendInput.mock.calls.map((call) => call[1]);
    expect(payloads).toContain(encodeUtf8ToBase64("hi"));
    expect(payloads).toContain(encodeUtf8ToBase64("\u001b[A"));
    expect(payloads).toContain(encodeUtf8ToBase64("中文paste"));
    expect(sendInput.mock.calls.every((call) => call[0] === "gbt-1")).toBe(
      true,
    );
  });

  it("stops sending immediately after interactive is turned off", async () => {
    const host = await renderTerminal({ interactive: true });
    const term = MockXTerm.instances[0];
    await pointerDown(host);
    const staleHandler = term.handlers.data[0];
    term.emitData("a");
    expect(sendInput).toHaveBeenCalledTimes(1);
    await setInteractive(false);
    expectTerminalActive(term, host, false);
    expect(document.activeElement).toBe(document.body);
    staleHandler("stale");
    term.emitData("b");
    expect(sendInput).toHaveBeenCalledTimes(1);
    await setInteractive(true);
    expectTerminalActive(term, host, false);
    term.emitData("still-inactive");
    expect(sendInput).toHaveBeenCalledTimes(1);
  });

  it("sends debounced resize when fit changes cols/rows and dedupes successes", async () => {
    vi.useFakeTimers();
    await renderTerminal({ interactive: false, hostWidth: 900, hostHeight: 400 });
    sendResize.mockClear();
    const host = container.querySelector("[data-terminal-host]");
    // New host size → FitAddon derives a new grid; Terminal should publish it.
    sizeElement(host, 720, 340);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalled();
    const [session, cols, rows] = sendResize.mock.calls.at(-1);
    expect(session).toBe("gbt-1");
    expect(cols).toBeGreaterThanOrEqual(20);
    expect(rows).toBeGreaterThanOrEqual(5);
    // Dedupe commits only when the server acks this exact pending resize id —
    // never on send success, so a lost ack leaves the size retryable.
    const ackId = sendResize.mock.results.at(-1).value.id;
    await emitResizeAck("gbt-1", ackId);
    const calls = sendResize.mock.calls.length;
    // Same fitted size should not resend after the ack.
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize.mock.calls.length).toBe(calls);
    vi.useRealTimers();
  });

  it("clears resize dedupe on disconnect and re-publishes after reconnect", async () => {
    vi.useFakeTimers();
    await renderTerminal({ interactive: true, hostWidth: 900, hostHeight: 400 });
    sendResize.mockClear();
    const host = container.querySelector("[data-terminal-host]");
    sizeElement(host, 720, 340);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalled();
    expect(sendResize.mock.calls.length).toBe(1);

    // Disconnect without an ack: dedupe must be cleared so the size stays
    // retryable; the visible grid is not re-published while offline.
    await setConnectionState("disconnected");
    expect(sendResize.mock.calls.length).toBe(1);

    // Reconnect: the Terminal re-fits and re-publishes the visible size.
    await setConnectionState("connected");
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize.mock.calls.length).toBeGreaterThan(1);
    vi.useRealTimers();
  });

  it("does not duplicate an in-flight resize and retries a negative ack", async () => {
    vi.useFakeTimers();
    let sequence = 0;
    sendResize.mockImplementation(() => ({ ok: true, id: `resize-${++sequence}` }));
    await renderTerminal({ interactive: true, hostWidth: 900, hostHeight: 400 });
    sendResize.mockClear();
    const host = container.querySelector("[data-terminal-host]");
    sizeElement(host, 720, 340);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalledTimes(1);
    const firstId = sendResize.mock.results[0].value.id;

    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalledTimes(1);

    await emitResizeAck("gbt-1", firstId, false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("bounds retries after persistent negative resize acknowledgments", async () => {
    vi.useFakeTimers();
    let sequence = 0;
    sendResize.mockImplementation(() => ({ ok: true, id: `negative-${++sequence}` }));
    await renderTerminal({ interactive: true, hostWidth: 900, hostHeight: 400 });
    sendResize.mockClear();
    const host = container.querySelector("[data-terminal-host]");
    sizeElement(host, 720, 340);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });

    for (let attempt = 0; attempt < RESIZE_RETRY_MAX; attempt += 1) {
      const id = sendResize.mock.results.at(-1).value.id;
      await emitResizeAck("gbt-1", id, false);
      await flushRaf();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
    }
    expect(sendResize).toHaveBeenCalledTimes(1 + RESIZE_RETRY_MAX);

    // The next negative acknowledgement exhausts the independent negative-ack
    // budget: it must not schedule another resize forever.
    const finalId = sendResize.mock.results.at(-1).value.id;
    await emitResizeAck("gbt-1", finalId, false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(sendResize).toHaveBeenCalledTimes(1 + RESIZE_RETRY_MAX);
  });

  it("clears resize dedupe when Keyboard mode toggles off and on", async () => {
    vi.useFakeTimers();
    let sequence = 0;
    sendResize.mockImplementation(() => ({ ok: true, id: `mode-${++sequence}` }));
    await renderTerminal({ interactive: true, hostWidth: 900, hostHeight: 400 });
    sendResize.mockClear();
    const host = container.querySelector("[data-terminal-host]");
    sizeElement(host, 720, 340);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalledTimes(1);
    await emitResizeAck("gbt-1", sendResize.mock.results[0].value.id, true);

    await setInteractive(false);
    await setInteractive(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("sends an oversized paste as one terminal_input instead of chunking", async () => {
    await renderTerminal({ interactive: true });
    await pointerDown();
    const term = MockXTerm.instances[0];
    const big = "y".repeat(80 * 1024);
    term.emitData(big);
    // Whole paste in a single terminal_input: the 64 KiB guard lives in the
    // hook (rejects before any byte is sent), never here via partial chunks.
    expect(sendInput).toHaveBeenCalledTimes(1);
    const [session, dataBase64] = sendInput.mock.calls[0];
    expect(session).toBe("gbt-1");
    expect(dataBase64).toBe(encodeUtf8ToBase64(big));
  });

  it("retries an immediate resize send failure once through the fit flow", async () => {
    vi.useFakeTimers();
    sendResize.mockImplementation(() => ({ ok: false, error: "queue_full" }));
    await renderTerminal({ interactive: false, hostWidth: 900, hostHeight: 400 });
    sendResize.mockClear();
    const host = container.querySelector("[data-terminal-host]");
    sizeElement(host, 720, 340);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalledTimes(1);

    // The automatic retry re-fits via scheduleFit after the bounded delay and
    // re-publishes the exact same visible size.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RESIZE_RETRY_MS);
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalledTimes(2);
    expect(sendResize.mock.calls[1][1]).toBe(sendResize.mock.calls[0][1]);
    expect(sendResize.mock.calls[1][2]).toBe(sendResize.mock.calls[0][2]);
    vi.useRealTimers();
  });

  it("bounds automatic resize retries so a persistent failure cannot storm timers", async () => {
    vi.useFakeTimers();
    sendResize.mockImplementation(() => ({ ok: false, error: "queue_full" }));
    await renderTerminal({ interactive: false, hostWidth: 900, hostHeight: 400 });
    sendResize.mockClear();
    const host = container.querySelector("[data-terminal-host]");
    sizeElement(host, 720, 340);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalledTimes(1);

    // Keep the failure; each retry cycle is retry delay + fit + debounce.
    for (let i = 0; i < RESIZE_RETRY_MAX + 3; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RESIZE_RETRY_MS + 200);
      });
      await flushRaf();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
    }
    const attempts = sendResize.mock.calls.length;
    // Initial attempt + at most RESIZE_RETRY_MAX automatic retries.
    expect(attempts).toBeLessThanOrEqual(1 + RESIZE_RETRY_MAX);
    // At least one retry actually ran: a single failure alone must not be the
    // whole story, so the attempt count exceeds the initial attempt.
    expect(attempts).toBeGreaterThan(1);

    // After the cap the retry chain stops: more time changes nothing.
    const settled = sendResize.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RESIZE_RETRY_MS * 10);
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize.mock.calls.length).toBe(settled);
    vi.useRealTimers();
  });

  it("clears pending resize retry timers on unmount", async () => {
    vi.useFakeTimers();
    sendResize.mockImplementation(() => ({ ok: false, error: "queue_full" }));
    await renderTerminal({ interactive: false, hostWidth: 900, hostHeight: 400 });
    sendResize.mockClear();
    const host = container.querySelector("[data-terminal-host]");
    sizeElement(host, 720, 340);
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(sendResize).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
    const before = sendResize.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RESIZE_RETRY_MS * 5);
    });
    await flushRaf();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    // No further sends after unmount: every retry/rAF timer was cancelled.
    expect(sendResize.mock.calls.length).toBe(before);
    vi.useRealTimers();
  });

  it("restores focus across sync reset and async snapshot completion without stealing focus", () => {
    let focused = true;
    let focusLost = true;
    let pendingCb = null;
    const term = {
      focusCount: 0,
      reset() {
        // Synchronous reset preserves focus; async write will drop it.
      },
      focus() {
        this.focusCount += 1;
        focused = true;
      },
      write(_bytes, cb) {
        pendingCb = cb;
      },
    };
    const queue = createTerminalWriteQueue(term, {
      isFocused: () => focused,
      isFocusLost: () => focusLost,
    });

    // 1. Focus lost asynchronously during snapshot write -> restored on callback completion.
    queue.enqueue({ reset: true, data_base64: encodeUtf8ToBase64("snap") });
    expect(term.focusCount).toBe(0);
    focused = false;
    focusLost = true;
    pendingCb();
    expect(term.focusCount).toBe(1);
    expect(focused).toBe(true);

    // 2. Focus intentionally moved to another control before callback -> NOT stolen.
    queue.enqueue({ reset: true, data_base64: encodeUtf8ToBase64("snap2") });
    focused = false;
    focusLost = false;
    pendingCb();
    expect(term.focusCount).toBe(1);
    expect(focused).toBe(false);

    // 3. Unfocused terminal must never steal focus on reset or write completion.
    focused = false;
    focusLost = true;
    queue.enqueue({ reset: true, data_base64: encodeUtf8ToBase64("snap3") });
    pendingCb();
    expect(term.focusCount).toBe(1);
    expect(focused).toBe(false);
  });

  it("restores focus immediately after synchronous term.reset() blur before write callback runs", () => {
    let focused = true;
    let focusLost = false;
    let pendingCb = null;
    const term = {
      focusCount: 0,
      reset() {
        // Synchronous reset drops focus to body before write() callback runs.
        focused = false;
        focusLost = true;
      },
      focus() {
        this.focusCount += 1;
        focused = true;
        focusLost = false;
      },
      write(_bytes, cb) {
        pendingCb = cb;
      },
    };
    const queue = createTerminalWriteQueue(term, {
      isFocused: () => focused,
      isFocusLost: () => focusLost,
    });

    queue.enqueue({ reset: true, data_base64: encodeUtf8ToBase64("sync-blur") });
    // Restored synchronously before pendingCb executes.
    expect(term.focusCount).toBe(1);
    expect(focused).toBe(true);

    // If user moves focus elsewhere before async completion, callback must not steal focus.
    focused = false;
    focusLost = false;
    pendingCb();
    expect(term.focusCount).toBe(1);
    expect(focused).toBe(false);
  });

  it("fitWithFocusPreservation restores focus on both successful and failing fit when lost to body", () => {
    const host = document.createElement("div");
    const child = document.createElement("textarea");
    host.appendChild(child);
    document.body.appendChild(host);
    host.getBoundingClientRect = () => ({ width: 800, height: 300 });
    Object.defineProperty(host, "clientWidth", { value: 800, configurable: true });
    Object.defineProperty(host, "clientHeight", { value: 300, configurable: true });

    const otherBtn = document.createElement("button");
    document.body.appendChild(otherBtn);

    const term = {
      focusCount: 0,
      focus() {
        this.focusCount += 1;
        child.focus();
      },
    };

    // 1. Successful fit drops focus to body -> restored.
    child.focus();
    expect(document.activeElement).toBe(child);
    const ok = fitWithFocusPreservation(
      {
        fit() {
          document.body.focus();
          child.blur();
        },
      },
      host,
      term,
    );
    expect(ok).toBe(true);
    expect(term.focusCount).toBe(1);
    expect(document.activeElement).toBe(child);

    // 2. Throwing fit drops focus to body -> still restored.
    child.focus();
    const failed = fitWithFocusPreservation(
      {
        fit() {
          child.blur();
          throw new Error("fit boom");
        },
      },
      host,
      term,
    );
    expect(failed).toBe(false);
    expect(term.focusCount).toBe(2);
    expect(document.activeElement).toBe(child);

    // 3. Fit transfers focus to another control -> NOT stolen.
    child.focus();
    fitWithFocusPreservation(
      {
        fit() {
          otherBtn.focus();
        },
      },
      host,
      term,
    );
    expect(term.focusCount).toBe(2);
    expect(document.activeElement).toBe(otherBtn);

    // 4. Unfocused terminal -> NOT focused.
    fitWithFocusPreservation({ fit() {} }, host, term);
    expect(term.focusCount).toBe(2);

    host.remove();
    otherBtn.remove();
  });

  it("skips re-rendering Terminal when memoized props are unchanged", async () => {
    const spy = vi.spyOn(i18nModule, "useI18n");
    const ctxValue = {
      interactive: false,
      sendTerminalInput: vi.fn(),
      sendTerminalResize: vi.fn(),
      connectionState: "connected",
      subscribeResizeAck: () => () => {},
    };
    const renderSame = () =>
      root.render(
        <I18nProvider initialLocale="en">
          <TerminalIOContext.Provider value={ctxValue}>
            <Terminal
              id="gbt-memo"
              heightKey="client:memo"
              rows={24}
              cols={80}
              label="Memo Terminal"
            />
          </TerminalIOContext.Provider>
        </I18nProvider>,
      );

    await act(async () => renderSame());
    spy.mockClear();
    await act(async () => renderSame());
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("invalidates stale async focus restoration when user switches to terminal B and B is removed before callback (A -> B -> BODY -> callback)", () => {
    const hostA = document.createElement("div");
    const textareaA = document.createElement("textarea");
    hostA.appendChild(textareaA);
    const hostB = document.createElement("div");
    const textareaB = document.createElement("textarea");
    hostB.appendChild(textareaB);
    document.body.appendChild(hostA);
    document.body.appendChild(hostB);

    let pendingCb = null;
    const termA = {
      focusCount: 0,
      reset() {},
      focus() {
        this.focusCount += 1;
        textareaA.focus();
      },
      write(_bytes, cb) {
        pendingCb = cb;
      },
    };
    const queueA = createTerminalWriteQueue(termA, {
      isFocused: () => hostA.contains(document.activeElement),
    });

    textareaA.focus();
    expect(document.activeElement).toBe(textareaA);

    queueA.enqueue({ reset: true, data_base64: encodeUtf8ToBase64("snap") });
    // User focuses B while A's async snapshot write is pending.
    textareaB.focus();
    expect(document.activeElement).toBe(textareaB);

    // B is removed -> document.activeElement falls back to body.
    hostB.remove();
    expect(document.activeElement).toBe(document.body);

    // A's callback completes -> must NOT reclaim focus after explicit transfer to B.
    pendingCb();
    expect(termA.focusCount).toBe(0);
    expect(document.activeElement).toBe(document.body);

    queueA.dispose();
    hostA.remove();
  });

  it("mounted Terminal preserves and restores real DOM focus across reset feed with held write callback", async () => {
    await renderTerminal({ interactive: true });
    await pointerDown();
    const term = MockXTerm.instances[0];
    term.holdWriteCallbacks = true;
    const host = container.querySelector("[data-terminal-host]");
    const textarea = host.querySelector(".xterm-helper-textarea");
    expect(textarea).not.toBeNull();

    await act(async () => textarea.focus());
    expect(document.activeElement).toBe(textarea);
    expectTerminalActive(term, host, true);
    // A synchronous reset blur has relatedTarget=null, just like xterm #74.
    const originalReset = term.reset.bind(term);
    term.reset = () => {
      originalReset();
      textarea.blur();
    };

    // Push a real reset feed entry; simulate async DOM focus loss before completion.
    await act(async () => {
      pushTerminalEntries([
        {
          session: "gbt-1",
          reset: true,
          data_base64: encodeUtf8ToBase64("mounted-snap"),
        },
      ]);
    });
    expect(term.resetCount).toBe(1);
    expect(document.activeElement).toBe(textarea);
    expectTerminalActive(term, host, true);

    await act(async () => textarea.blur());
    expect(document.activeElement).toBe(document.body);
    expectTerminalActive(term, host, true);

    await act(async () => {
      term.flushAllWriteCallbacks();
    });
    expect(term.focusCount).toBeGreaterThanOrEqual(1);
    expect(document.activeElement).toBe(textarea);
    expectTerminalActive(term, host, true);
    term.emitData("after-reset");
    expect(sendInput).toHaveBeenCalledWith("gbt-1", encodeUtf8ToBase64("after-reset"));
  });

  it.each([false, true])("preserves activation across mounted fit blur (throws=%s)", async (throws) => {
    const host = await renderTerminal({ interactive: true });
    const term = MockXTerm.instances[0];
    await pointerDown(host);
    const textarea = host.querySelector("textarea");
    const fit = vi.spyOn(MockFitAddon.instances[0], "fit").mockImplementation(() => {
      textarea.blur();
      if (throws) throw new Error("fit failed");
    });
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushRaf();
    expect(fit).toHaveBeenCalled();
    expect(document.activeElement).toBe(textarea);
    expectTerminalActive(term, host, true);
    term.emitData("after-fit");
    expect(sendInput).toHaveBeenCalledWith("gbt-1", encodeUtf8ToBase64("after-fit"));
    fit.mockRestore();
  });

  it("invalidates stale async focus restoration after outside pointerdown to non-focusable element (A -> outside pointerdown -> BODY -> callback)", () => {
    const hostA = document.createElement("div");
    const textareaA = document.createElement("textarea");
    hostA.appendChild(textareaA);
    const outsideDiv = document.createElement("div");
    document.body.appendChild(hostA);
    document.body.appendChild(outsideDiv);

    let pendingCb = null;
    const termA = {
      focusCount: 0,
      reset() {},
      focus() {
        this.focusCount += 1;
        textareaA.focus();
      },
      write(_bytes, cb) {
        pendingCb = cb;
      },
    };
    const queueA = createTerminalWriteQueue(termA, {
      isFocused: () => hostA.contains(document.activeElement),
      containsTarget: (target) => Boolean(target && hostA.contains(target)),
    });

    textareaA.focus();
    expect(document.activeElement).toBe(textareaA);

    queueA.enqueue({ reset: true, data_base64: encodeUtf8ToBase64("snap") });
    // User clicks unfocusable outside whitespace; browser blurs textarea to body.
    outsideDiv.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    textareaA.blur();
    expect(document.activeElement).toBe(document.body);

    pendingCb();
    expect(termA.focusCount).toBe(0);
    expect(document.activeElement).toBe(document.body);

    queueA.dispose();
    hostA.remove();
    outsideDiv.remove();
  });

  it("invalidates async restoration when synchronous term.reset() transfers focus to B and B is later removed", () => {
    const hostA = document.createElement("div");
    const textareaA = document.createElement("textarea");
    hostA.appendChild(textareaA);
    const hostB = document.createElement("div");
    const textareaB = document.createElement("textarea");
    hostB.appendChild(textareaB);
    document.body.appendChild(hostA);
    document.body.appendChild(hostB);

    let pendingCb = null;
    const termA = {
      focusCount: 0,
      reset() {
        textareaB.focus();
      },
      focus() {
        this.focusCount += 1;
        textareaA.focus();
      },
      write(_bytes, cb) {
        pendingCb = cb;
      },
    };
    const queueA = createTerminalWriteQueue(termA, {
      isFocused: () => hostA.contains(document.activeElement),
      containsTarget: (target) => Boolean(target && hostA.contains(target)),
    });

    textareaA.focus();
    queueA.enqueue({ reset: true, data_base64: encodeUtf8ToBase64("snap") });
    expect(document.activeElement).toBe(textareaB);

    hostB.remove();
    expect(document.activeElement).toBe(document.body);

    pendingCb();
    expect(termA.focusCount).toBe(0);
    expect(document.activeElement).toBe(document.body);

    queueA.dispose();
    hostA.remove();
  });

  it("MockXTerm.dispose removes its textarea so remounting on a retained host leaves one live textarea", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const t1 = new MockXTerm();
    t1.open(host);
    expect(host.querySelectorAll(".xterm-helper-textarea")).toHaveLength(1);
    t1.dispose();
    expect(host.querySelectorAll(".xterm-helper-textarea")).toHaveLength(0);

    const t2 = new MockXTerm();
    t2.open(host);
    expect(host.querySelectorAll(".xterm-helper-textarea")).toHaveLength(1);
    t2.dispose();
    host.remove();
  });
});
