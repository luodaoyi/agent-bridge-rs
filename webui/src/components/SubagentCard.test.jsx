import fs from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as i18nModule from "../i18n/index.js";
import { I18nProvider } from "../i18n/index.js";
import { MockXTerm } from "../test/mockXterm.js";
import { SubagentCard } from "./SubagentCard.jsx";

vi.mock("@xterm/xterm", () => ({
  Terminal: MockXTerm,
}));

vi.mock("@xterm/addon-fit", () => {
  class MockFitAddon {
    activate() {}
    fit() {}
    dispose() {}
  }
  return { FitAddon: MockFitAddon };
});

function baseSession(overrides = {}) {
  return {
    session: "gbt-layout",
    owner: "Codex Test",
    client_session_id: "thread-layout",
    client_state: "connected",
    phase: "running",
    title: "Layout Stability Task",
    cwd: "C:\\work\\layout",
    process_id: 42,
    updated_at_ms: Date.now(),
    activity: "working",
    hook_event: null,
    tool_name: null,
    waiting_reason: null,
    rows: 24,
    cols: 80,
    ...overrides,
  };
}

describe("SubagentCard fixed layout & floating alerts", () => {
  let container;
  let root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    MockXTerm.reset();
    vi.stubGlobal("requestAnimationFrame", (cb) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    MockXTerm.reset();
    vi.unstubAllGlobals();
  });

  async function renderCard(session, collapsed = false) {
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <SubagentCard
            session={session}
            heightKey="client:thread-layout"
            collapsed={collapsed}
            onToggle={() => {}}
            onClose={() => {}}
            busy={false}
          />
        </I18nProvider>,
      );
    });
  }

  it("always renders all 7 meta fields with '-' placeholders when hook/tool are absent", async () => {
    await renderCard(baseSession({ hook_event: null, tool_name: null }));
    const emptyFields = [...container.querySelectorAll(".meta-grid .meta-field")];
    expect(emptyFields).toHaveLength(7);
    expect(emptyFields[4].querySelector(".meta-value").textContent).toBe("-");
    expect(emptyFields[5].querySelector(".meta-value").textContent).toBe("-");
    expect(container.querySelector(".terminal-spacer")).toBeNull();

    await renderCard(
      baseSession({
        hook_event: "pre_tool_use",
        tool_name: "Bash",
      }),
    );
    const activeFields = [...container.querySelectorAll(".meta-grid .meta-field")];
    expect(activeFields).toHaveLength(7);
    expect(activeFields[4].querySelector(".meta-value").textContent).toBe(
      "pre_tool_use",
    );
    expect(activeFields[5].querySelector(".meta-value").textContent).toBe("Bash");
  });

  it("renders waiting_reason and lifecycle hint inside floating overlay without shifting terminal flow", async () => {
    await renderCard(
      baseSession({
        client_state: "disconnected",
        waiting_reason: "Waiting for confirmation",
      }),
    );
    const body = container.querySelector(".subagent-body");
    const overlay = body.querySelector('[data-floating-alerts="true"]');
    expect(overlay).not.toBeNull();
    expect(overlay.querySelector('[data-lifecycle-hint="disconnected"]')).not.toBeNull();
    expect(overlay.querySelector('[data-waiting-overlay="true"]')).not.toBeNull();

    const metaGrid = body.querySelector(".meta-grid");
    const terminalShell = body.querySelector(".terminal-shell");
    expect(metaGrid.nextElementSibling).toBe(terminalShell);

    const badge = container.querySelector('[data-alert-badge="true"]');
    expect(badge).not.toBeNull();
    expect(badge.getAttribute("aria-expanded")).toBe("true");

    const details = container.querySelector("details.subagent-card");
    expect(details.open).toBe(true);

    await act(async () => {
      badge.click();
    });
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    expect(body.querySelector('[data-floating-alerts="true"]')).toBeNull();
    expect(details.open).toBe(true);
  });

  it("keeps static CSS layout invariants intact to prevent layout shift regressions", () => {
    const cssPath = path.resolve(process.cwd(), "src", "index.css");
    const css = fs.readFileSync(cssPath, "utf8");

    const metaGridBlock = css.match(/\.meta-grid\s*\{[^}]*\}/)?.[0] ?? "";
    expect(metaGridBlock).toContain("display: grid");
    expect(metaGridBlock).not.toContain("flex-wrap: wrap");

    const terminalLabelBlock =
      css.match(/\.terminal-label\s*\{[^}]*\}/)?.[0] ?? "";
    expect(terminalLabelBlock).toContain("white-space: nowrap");
    expect(terminalLabelBlock).not.toContain("overflow-wrap: anywhere");

    const floatingStackBlock =
      css.match(/\.page-floating-stack\s*\{[^}]*\}/)?.[0] ?? "";
    expect(floatingStackBlock).toContain("position: fixed");

    const floatingAlertsBlock =
      css.match(/\.subagent-floating-alerts\s*\{[^}]*\}/)?.[0] ?? "";
    expect(floatingAlertsBlock).toContain("position: absolute");
  });

  it("renders Pi worker badge when session.worker is pi", async () => {
    await renderCard(baseSession({ worker: "pi" }));
    const badges = [...container.querySelectorAll(".subagent-title-row .badge")].map(
      (node) => node.textContent,
    );
    expect(badges).toContain("Pi");
  });

  it("skips re-rendering SubagentCard when memoized props are unchanged", async () => {
    const session = baseSession();
    const onToggle = vi.fn();
    const onClose = vi.fn();
    const spy = vi.spyOn(i18nModule, "useI18n");

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <SubagentCard
            session={session}
            heightKey="client:thread-layout"
            collapsed={false}
            onToggle={onToggle}
            onClose={onClose}
            busy={false}
          />
        </I18nProvider>,
      );
    });
    spy.mockClear();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <SubagentCard
            session={session}
            heightKey="client:thread-layout"
            collapsed={false}
            onToggle={onToggle}
            onClose={onClose}
            busy={false}
          />
        </I18nProvider>,
      );
    });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
