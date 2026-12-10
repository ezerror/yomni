import { useEffect, useId, useRef, useState } from "react";
import type { ISearchOptions, SearchAddon } from "@xterm/addon-search";
import type { PluginSurfaceSnapshot } from "@yomni/contracts";
import { IconButton, Input, isImeComposing } from "@yomni/ui";
import { ChevronDown, ChevronUp, Type, X } from "@yomni/ui/icons";

const labels = {
  en: {
    find: "Find in terminal",
    case: "Match case",
    regex: "Regular expression",
    invalid: "Invalid regular expression",
    none: "No matches",
    previous: "Previous match",
    next: "Next match",
    close: "Close find",
  },
  zh: {
    find: "在终端中查找",
    case: "区分大小写",
    regex: "正则表达式",
    invalid: "正则表达式无效",
    none: "无匹配项",
    previous: "上一处匹配",
    next: "下一处匹配",
    close: "关闭查找",
  },
};

export function terminalFindShortcut(event: Pick<KeyboardEvent, "key" | "altKey" | "shiftKey" | "metaKey" | "ctrlKey" | "isComposing" | "keyCode">) {
  return !isImeComposing(event) && event.key.toLowerCase() === "f" &&
    !event.shiftKey && !event.altKey && (event.ctrlKey || event.metaKey);
}

export function TerminalFind({
  addon,
  initialQuery,
  focusRequest,
  locale,
  theme,
  close,
}: {
  addon: SearchAddon;
  initialQuery: string;
  focusRequest: number;
  locale: string;
  theme: PluginSurfaceSnapshot["theme"];
  close(): void;
}) {
  const t = locale.startsWith("zh") ? labels.zh : labels.en;
  const input = useRef<HTMLInputElement>(null);
  const statusId = useId();
  const [query, setQuery] = useState(initialQuery);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [matches, setMatches] = useState({ resultCount: 0, resultIndex: -1 });
  const options: ISearchOptions = {
    caseSensitive,
    regex,
    decorations: {
      matchBackground: theme?.colors?.soft || "#434954",
      matchBorder: theme?.colors?.line || "#727986",
      matchOverviewRuler: theme?.colors?.line || "#727986",
      activeMatchBackground: theme?.colors?.control || "#434954",
      activeMatchBorder: theme?.accent || "#9ca8bb",
      activeMatchColorOverviewRuler: theme?.accent || "#9ca8bb",
    },
  };
  function find(direction: "next" | "previous", incremental = false) {
    const reset = (invalid: boolean) => {
      addon.findNext("");
      setInvalid(invalid);
      setMatches({ resultCount: 0, resultIndex: -1 });
    };
    if (!query) return reset(false);
    if (regex) {
      try {
        new RegExp(query);
      } catch {
        return reset(true);
      }
    }
    setInvalid(false);
    if (direction === "previous") addon.findPrevious(query, options);
    else addon.findNext(query, { ...options, incremental });
  }
  useEffect(() => {
    const subscription = addon.onDidChangeResults(setMatches);
    return () => {
      subscription.dispose();
      addon.findNext("");
    };
  }, [addon]);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusRequest]);
  useEffect(() => {
    // In xterm search 0.16, changing options alone can reuse the old match count.
    addon.clearDecorations();
  }, [addon, caseSensitive, regex, theme]);
  useEffect(() => {
    find("next", true);
  }, [query, regex, caseSensitive, theme]);

  const canNavigate = !!query && !invalid && matches.resultCount !== 0;
  return (
    <div
      className="terminal-find"
      role="search"
      aria-label={t.find}
      onKeyDown={(event) => {
        if (isImeComposing(event.nativeEvent)) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        } else if (terminalFindShortcut(event.nativeEvent)) {
          event.preventDefault();
          event.stopPropagation();
          input.current?.focus();
          input.current?.select();
        } else if (event.key === "Enter" && event.target === input.current) {
          event.preventDefault();
          if (canNavigate) find(event.shiftKey ? "previous" : "next");
        }
      }}
    >
      <Input
        ref={input}
        className="terminal-find-input"
        label={t.find}
        hideLabel
        aria-describedby={statusId}
        error={invalid}
        placeholder={t.find}
        value={query}
        maxLength={512}
        onChange={setQuery}
      />
      <span id={statusId} className="terminal-find-status" aria-live="polite">
        {invalid ? t.invalid : query && (matches.resultCount === 0
          ? t.none
          : matches.resultIndex < 0
            ? matches.resultCount
            : `${matches.resultIndex + 1}/${matches.resultCount}`)}
      </span>
      <div className="terminal-find-actions">
        <IconButton size="icon" variant="ghost" title={t.case} aria-label={t.case} aria-pressed={caseSensitive} onClick={() => setCaseSensitive(!caseSensitive)}>
          <Type size={14} />
        </IconButton>
        <IconButton size="icon" variant="ghost" title={t.regex} aria-label={t.regex} aria-pressed={regex} onClick={() => setRegex(!regex)}>
          .*
        </IconButton>
        <IconButton size="icon" variant="ghost" title={t.previous} aria-label={t.previous} disabled={!canNavigate} onClick={() => find("previous")}>
          <ChevronUp size={14} />
        </IconButton>
        <IconButton size="icon" variant="ghost" title={t.next} aria-label={t.next} disabled={!canNavigate} onClick={() => find("next")}>
          <ChevronDown size={14} />
        </IconButton>
        <IconButton size="icon" variant="ghost" title={t.close} aria-label={t.close} onClick={close}>
          <X size={14} />
        </IconButton>
      </div>
    </div>
  );
}
