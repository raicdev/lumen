import { ArrowDown, ArrowUp, CaseSensitive, Regex, WholeWord, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import {
  hideTerminalFind,
  setTerminalFindQuery,
  terminalFindStep,
  toggleTerminalFindOption,
  useTerminalFind,
  type TerminalFindOption,
} from "../lib/terminal-find";
import { TERMINAL_FIND_HIGHLIGHT_LIMIT } from "../lib/terminals";
import { findResultSummary } from "../../shared/terminal-find";
import { t } from "../lib/i18n";

/** Alt+C / Alt+W / Alt+R in the input, as in the editor's find widget. */
const OPTION_KEYS: Record<string, TerminalFindOption> = { KeyC: "caseSensitive", KeyW: "wholeWord", KeyR: "regex" };

function Toggle({ active, title, onClick, children }: { active: boolean; title: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={`search-toggle${active ? " active" : ""}`} title={title} aria-pressed={active} onClick={onClick}>
      {children}
    </button>
  );
}

/**
 * The terminal's find widget, floating at the top right of the terminal (VS
 * Code's). Typing searches as you go; Enter / Shift+Enter (and F3 / Shift+F3)
 * go to the next / previous match, Escape closes it.
 */
export function TerminalFindWidget({ id }: { id: string }) {
  const state = useTerminalFind(id);
  const inputRef = useRef<HTMLInputElement>(null);
  // Requests made before this view mounted (the terminal moved, the panel came back) do not take the focus.
  const handledFocus = useRef(state.focusRequest);

  useEffect(() => {
    if (!state.visible || state.focusRequest === handledFocus.current) return;
    handledFocus.current = state.focusRequest;
    const input = inputRef.current;
    input?.focus();
    input?.select();
  }, [state.visible, state.focusRequest]);

  if (!state.visible) return null;

  const summary = findResultSummary(state.query, state.resultIndex, state.resultCount, TERMINAL_FIND_HIGHLIGHT_LIMIT);
  const label = summary.kind === "none" ? t("No results") : summary.kind === "position" ? t("{0} of {1}", summary.position, summary.total) : "";
  const hasMatches = summary.kind === "position";

  return (
    <div
      className={`terminal-find${summary.kind === "none" ? " no-results" : ""}`}
      role="dialog"
      aria-label={t("Find")}
      // The terminal's menu stays out of the widget (the input keeps its own).
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div className="terminal-find-field">
        <input
          ref={inputRef}
          type="text"
          className="terminal-find-input"
          placeholder={t("Find")}
          aria-label={t("Find")}
          spellCheck={false}
          value={state.query}
          onChange={(e) => setTerminalFindQuery(id, e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
            if ((e.key === "Enter" && plain) || e.key === "F3") {
              e.preventDefault();
              terminalFindStep(id, e.shiftKey ? "previous" : "next");
            } else if (e.key === "Escape" && plain && !e.shiftKey) {
              e.preventDefault();
              hideTerminalFind(id);
            } else if (e.altKey && !e.ctrlKey && !e.metaKey && OPTION_KEYS[e.code]) {
              e.preventDefault();
              toggleTerminalFindOption(id, OPTION_KEYS[e.code]!);
            } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyF") {
              // Ctrl+F again: keep the widget, select the term (no browser find bar).
              e.preventDefault();
              e.currentTarget.select();
            }
          }}
        />
        <Toggle active={state.caseSensitive} title={t("Match Case (Alt+C)")} onClick={() => toggleTerminalFindOption(id, "caseSensitive")}>
          <CaseSensitive size={16} />
        </Toggle>
        <Toggle active={state.wholeWord} title={t("Match Whole Word (Alt+W)")} onClick={() => toggleTerminalFindOption(id, "wholeWord")}>
          <WholeWord size={16} />
        </Toggle>
        <Toggle active={state.regex} title={t("Use Regular Expression (Alt+R)")} onClick={() => toggleTerminalFindOption(id, "regex")}>
          <Regex size={15} />
        </Toggle>
      </div>
      <span className="terminal-find-count" aria-live="polite">
        {label}
      </span>
      <button
        type="button"
        className="icon-btn"
        title={t("Previous Match (Shift+Enter)")}
        disabled={!hasMatches}
        onClick={() => terminalFindStep(id, "previous")}
      >
        <ArrowUp size={14} />
      </button>
      <button type="button" className="icon-btn" title={t("Next Match (Enter)")} disabled={!hasMatches} onClick={() => terminalFindStep(id, "next")}>
        <ArrowDown size={14} />
      </button>
      <button type="button" className="icon-btn" title={t("Close (Escape)")} onClick={() => hideTerminalFind(id)}>
        <X size={14} />
      </button>
    </div>
  );
}
