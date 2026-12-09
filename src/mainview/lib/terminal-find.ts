import { useSyncExternalStore } from "react";
import type { ISearchOptions } from "@xterm/addon-search";
import type { IDisposable } from "@xterm/xterm";
import { terminalService } from "./terminals";
import { themeColor } from "./theme";
import { opaqueColor } from "../../shared/terminal-find";

/**
 * Find in the terminal (workbench.action.terminal.focusFind / findNext /
 * findPrevious / hideFind): one find state per terminal, driving the
 * terminal's search addon. The widget (components/TerminalFind.tsx) shows it
 * wherever the terminal is, in the panel or in an editor tab.
 */

export type TerminalFindOption = "caseSensitive" | "wholeWord" | "regex";

export type TerminalFindState = {
  visible: boolean;
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  /** From the addon's onDidChangeResults: the selected match (-1: none) and how many there are (up to the highlight limit). */
  resultIndex: number;
  resultCount: number;
  /** Bumped when the widget's input should take the focus (and select its text). */
  focusRequest: number;
};

const INITIAL: TerminalFindState = {
  visible: false,
  query: "",
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  resultIndex: -1,
  resultCount: 0,
  focusRequest: 0,
};

const states = new Map<string, TerminalFindState>();
const listeners = new Set<() => void>();
const resultListeners = new Map<string, IDisposable>();

function stateOf(id: string): TerminalFindState {
  return states.get(id) ?? INITIAL;
}

function update(id: string, patch: Partial<TerminalFindState>) {
  states.set(id, { ...stateOf(id), ...patch });
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The find state of a terminal (React). */
export function useTerminalFind(id: string): TerminalFindState {
  return useSyncExternalStore(subscribe, () => stateOf(id));
}

export function terminalFindState(id: string): TerminalFindState {
  return stateOf(id);
}

/** Match highlights in the theme's colors (terminal.findMatch*, editor.findMatch* by default). */
function decorations(): NonNullable<ISearchOptions["decorations"]> {
  const background = themeColor("terminal.background");
  const ruler = themeColor("editorOverviewRuler.findMatchForeground") ?? "#d18616";
  return {
    activeMatchBackground: opaqueColor(themeColor("terminal.findMatchBackground"), background) ?? "#a8ac94",
    activeMatchBorder: themeColor("terminal.findMatchBorder") ?? themeColor("editor.findMatchBorder"),
    activeMatchColorOverviewRuler: ruler,
    matchBackground: opaqueColor(themeColor("terminal.findMatchHighlightBackground"), background) ?? "#515c6a",
    matchBorder: themeColor("terminal.findMatchHighlightBorder") ?? themeColor("editor.findMatchHighlightBorder"),
    matchOverviewRuler: ruler,
  };
}

function run(id: string, direction: "next" | "previous", incremental: boolean) {
  const addon = terminalService.searchAddon(id);
  if (!addon) return;
  if (!resultListeners.has(id)) {
    resultListeners.set(
      id,
      addon.onDidChangeResults(({ resultIndex, resultCount }) => update(id, { resultIndex, resultCount })),
    );
  }
  const state = stateOf(id);
  if (!state.query) {
    addon.clearDecorations();
    update(id, { resultIndex: -1, resultCount: 0 });
    return;
  }
  const options: ISearchOptions = {
    caseSensitive: state.caseSensitive,
    wholeWord: state.wholeWord,
    regex: state.regex,
    incremental,
    decorations: decorations(),
  };
  try {
    if (direction === "next") addon.findNext(state.query, options);
    else addon.findPrevious(state.query, options);
  } catch {
    // An unfinished regular expression: no matches until it is valid.
    addon.clearDecorations();
    update(id, { resultIndex: -1, resultCount: 0 });
  }
}

/** Shows the find widget and focuses its input; a one-line selection becomes the search term. */
export function showTerminalFind(id: string) {
  const state = stateOf(id);
  const selected = terminalService.selectedLine(id);
  update(id, { visible: true, query: selected || state.query, focusRequest: state.focusRequest + 1 });
  if (stateOf(id).query) run(id, "next", true);
}

/** Hides the widget and its highlights; `focusTerminal`: the terminal takes the focus back. */
export function hideTerminalFind(id: string, focusTerminal = true) {
  if (!stateOf(id).visible) return;
  update(id, { visible: false });
  terminalService.searchAddon(id)?.clearDecorations();
  if (focusTerminal) terminalService.focus(id);
}

/** The search term changed (typing): search from the current match on. */
export function setTerminalFindQuery(id: string, query: string) {
  update(id, { query });
  run(id, "next", true);
}

export function toggleTerminalFindOption(id: string, option: TerminalFindOption) {
  update(id, { [option]: !stateOf(id)[option] });
  // The addon compares the options with the ones it just stored, so it would keep the old
  // highlights: clearing them (and its cached term) makes it highlight again.
  terminalService.searchAddon(id)?.clearDecorations();
  run(id, "next", true);
}

/** Next / previous match; without a search term, shows the widget instead. */
export function terminalFindStep(id: string, direction: "next" | "previous") {
  const state = stateOf(id);
  if (!state.query) {
    showTerminalFind(id);
    return;
  }
  if (!state.visible) update(id, { visible: true });
  run(id, direction, false);
}

// Escape in a terminal whose find widget is open closes the widget (the shell does not get it).
terminalService.addKeyFilter((id, event) => {
  if (event.type !== "keydown" || event.key !== "Escape" || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return true;
  if (!stateOf(id).visible) return true;
  event.preventDefault();
  hideTerminalFind(id, false);
  return false;
});

// A closed terminal's find state goes with it.
terminalService.onEvent((event) => {
  if (event.type !== "closed") return;
  resultListeners.get(event.id)?.dispose();
  resultListeners.delete(event.id);
  if (states.delete(event.id)) for (const listener of listeners) listener();
});
