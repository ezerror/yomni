import React, { useState } from "react";
import { Menu, type MenuItem } from "@yomni/ui/menu";
import {
  ChevronDown,
  Ellipsis as MoreHorizontal,
  WholeWord,
  EyeOff,
  Copy,
  ListCollapse,
  ListFilter,
  GitBranch,
} from "@yomni/ui/icons";
import type { Translate } from "../src/i18n";
type Scope = { kind: string; ref?: string };
type GitOptions = import("../src/review-scopes").GitReviewOptions;
export type ReviewTurnItem = {
  runId: string;
  recordedAt: number;
  files: number;
};
function turnTimeFormat(locale: string) {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}
export function reviewTurnTime(value: number, locale: string) {
  return turnTimeFormat(locale).format(value);
}
type ScopeProps = {
  git: GitOptions;
  scope?: Scope;
  onSelect: (kind: string, ref?: string) => void;
  t: Translate;
  locale: string;
};

export function ReviewScopeMenu({
  git,
  scope,
  label,
  locale,
  onSelect,
  t,
  turns,
  runId,
  onSelectTurn,
}: Omit<ScopeProps, "git"> & {
  label: string;
  git?: GitOptions;
  turns: readonly ReviewTurnItem[];
  runId?: string;
  onSelectTurn: (runId: string) => void;
}) {
  const turnFormat = React.useMemo(() => turnTimeFormat(locale), [locale]);
  const commitFormat = React.useMemo(
    () => new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
    [locale],
  );
  const names = {
    turn: t("review.scope.lastTurn"),
    uncommitted: t("review.scope.uncommitted"),
    unstaged: t("review.scope.unstaged"),
    staged: t("review.scope.staged"),
  };
  const items: MenuItem[] = Object.entries(names).map(([kind, label]) => ({
    label,
    checked:
      scope?.kind === kind &&
      (kind !== "turn" || !turns.length || runId === turns[0]?.runId),
    disabled: kind !== "turn" && !git,
    separatorBefore: kind === "uncommitted",
    onSelect: () => {
      if (kind === "turn" && turns[0]) onSelectTurn(turns[0].runId);
      else onSelect(kind);
    },
  }));
  if (turns.length > 1) {
    items.splice(1, 0, {
      label: t("review.scope.history"),
      submenuWidth: 260,
      children: turns.map((turn) => ({
        label: turnFormat.format(turn.recordedAt),
        shortcut: t(
          turn.files === 1 ? "review.summary.edited_one" : "review.summary.edited_other",
        ).replace("$", String(turn.files)),
        checked: scope?.kind === "turn" && runId === turn.runId,
        onSelect: () => onSelectTurn(turn.runId),
      })),
    });
  }
  items.push({
    label: t("review.scope.commits"),
    submenuWidth: 380,
    separatorBefore: true,
    disabled: !git?.commits.length,
    children: (git?.commits ?? []).map((item) => ({
      label: item.label,
      checked: scope?.kind === "commit" && scope.ref === item.ref,
      shortcut: item.date
        ? commitFormat.format(new Date(item.date))
        : undefined,
      onSelect: () => onSelect("commit", item.ref),
    })),
  });
  items.push({
    label: t("review.scope.branches"),
    checked: scope?.kind === "branch",
    disabled: !git,
    onSelect: () => onSelect("branch"),
  });
  return (
    <Menu
      popupAlign="start"
      className="review-scope-menu"
      label={t("review.scope.label")}
      triggerContent={
        <>
          <span className="review-scope-label">{label}</span>
          <ChevronDown />
        </>
      }
      items={items}
    />
  );
}

export function ReviewOptionsMenu({
  words,
  whitespace,
  hideTestFiles,
  toggleWords,
  toggleWhitespace,
  toggleTestFiles,
  copy,
  showCopy,
  canCopy,
  allCollapsed,
  collapse,
  t,
}: {
  words: boolean;
  whitespace: boolean;
  hideTestFiles: boolean;
  toggleWords: () => void;
  toggleWhitespace: () => void;
  toggleTestFiles?: () => void;
  copy: () => void;
  showCopy: boolean;
  canCopy: boolean;
  allCollapsed: boolean;
  collapse?: () => void;
  t: Translate;
}) {
  const items: MenuItem[] = [
    {
      label: t("review.options.words"),
      icon: WholeWord,
      checked: words,
      onSelect: toggleWords,
    },
    {
      label: t("review.options.whitespace"),
      icon: EyeOff,
      checked: whitespace,
      onSelect: toggleWhitespace,
    },
  ];
  if (toggleTestFiles)
    items.push({
      label: t("review.options.hideTestFiles"),
      icon: ListFilter,
      checked: hideTestFiles,
      onSelect: toggleTestFiles,
    });
  if (showCopy)
    items.push({
      label: t("review.options.copy"),
      icon: Copy,
      disabled: !canCopy,
      onSelect: copy,
    });
  if (collapse)
    items.push({
      label: allCollapsed
        ? t("review.options.expandAll")
        : t("review.options.collapseAll"),
      icon: ListCollapse,
      onSelect: collapse,
    });
  return (
    <Menu
      className="review-options-menu"
      label={t("review.options.label")}
      triggerContent={<MoreHorizontal />}
      items={items}
    />
  );
}

export function ReviewBranchMenu({ git, scope, onSelect, t }: ScopeProps) {
  const [query, setQuery] = useState("");
  const candidates = git.branches
    .filter(
      (item) => item.label !== git.currentBranch || item.ref === scope?.ref,
    )
    .filter((item) => item.label.toLowerCase().includes(query.toLowerCase()));
  return (
    <Menu
      popupAlign="start"
      className="review-branch-menu"
      label={t("review.branch.select")}
      triggerContent={
        <>
          {git.branches.find((item) => item.ref === scope?.ref)?.label ??
            t("review.branch.select")}
          <ChevronDown />
        </>
      }
      header={
        <input
          className="review-branch-search"
          aria-label={t("review.branch.search")}
          placeholder={t("review.branch.search")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      }
      items={
        candidates.length
          ? candidates.map((item) => ({
              label: item.label,
              icon: GitBranch,
              checked: item.ref === scope?.ref,
              onSelect: () => onSelect("branch", item.ref),
            }))
          : [
              {
                label: t(
                  query ? "review.branch.noMatch" : "review.branch.empty",
                ),
                disabled: true,
              },
            ]
      }
    />
  );
}
