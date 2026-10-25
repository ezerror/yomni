import React, { useState } from "react";
import { Menu, type MenuItem } from "@anypal/ui/menu";
import { CaretDownIcon as ChevronDown } from "@phosphor-icons/react/dist/csr/CaretDown";
import { DotsThreeIcon as MoreHorizontal } from "@phosphor-icons/react/dist/csr/DotsThree";
import { TextAaIcon as WholeWord } from "@phosphor-icons/react/dist/csr/TextAa";
import { EyeSlashIcon as EyeOff } from "@phosphor-icons/react/dist/csr/EyeSlash";
import { CopyIcon as Copy } from "@phosphor-icons/react/dist/csr/Copy";
import { ListIcon as ListCollapse } from "@phosphor-icons/react/dist/csr/List";
import { GitBranchIcon as GitBranch } from "@phosphor-icons/react/dist/csr/GitBranch";

import type { Translate } from "../src/i18n";
type Scope = { kind: string; ref?: string };
type GitOptions = import("../src/review-scopes").GitReviewOptions;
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
}: Omit<ScopeProps, "git"> & { label: string; git?: GitOptions }) {
  const names = {
    turn: t("review.scope.lastTurn"),
    uncommitted: t("review.scope.uncommitted"),
    unstaged: t("review.scope.unstaged"),
    staged: t("review.scope.staged"),
  };
  const items: MenuItem[] = Object.entries(names).map(([kind, label]) => ({
    label,
    checked: scope?.kind === kind,
    disabled: kind !== "turn" && !git,
    separatorBefore: kind === "uncommitted",
    onSelect: () => onSelect(kind),
  }));
  items.push({
    label: t("review.scope.commits"),
    submenuWidth: 380,
    separatorBefore: true,
    disabled: !git?.commits.length,
    children: (git?.commits ?? []).map((item) => ({
      label: item.label,
      checked: scope?.kind === "commit" && scope.ref === item.ref,
      shortcut: item.date
        ? new Intl.DateTimeFormat(locale, {
            month: "short",
            day: "numeric",
          }).format(new Date(item.date))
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
          {label}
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
  toggleWords,
  toggleWhitespace,
  copy,
  showCopy,
  canCopy,
  allCollapsed,
  collapse,
  t,
}: {
  words: boolean;
  whitespace: boolean;
  toggleWords: () => void;
  toggleWhitespace: () => void;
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
