import React, { useState } from "react";
import { Menu, type MenuItem } from "@pal/ui/menu";
import { CaretDownIcon as ChevronDown } from "@phosphor-icons/react/dist/csr/CaretDown";
import { DotsThreeIcon as MoreHorizontal } from "@phosphor-icons/react/dist/csr/DotsThree";
import { TextAaIcon as WholeWord } from "@phosphor-icons/react/dist/csr/TextAa";
import { EyeSlashIcon as EyeOff } from "@phosphor-icons/react/dist/csr/EyeSlash";
import { CopyIcon as Copy } from "@phosphor-icons/react/dist/csr/Copy";
import { ListIcon as ListCollapse } from "@phosphor-icons/react/dist/csr/List";
import { GitBranchIcon as GitBranch } from "@phosphor-icons/react/dist/csr/GitBranch";

type Translate = (cn: string, en: string) => string;
type Scope = { kind: string; ref?: string };
type GitOptions = import("../src/review-scopes").GitReviewOptions;
type ScopeProps = {
  git: GitOptions;
  scope?: Scope;
  onSelect: (kind: string, ref?: string) => void;
  t: Translate;
};

export function ReviewScopeMenu({
  git,
  scope,
  label,
  onSelect,
  t,
}: ScopeProps & { label: string }) {
  const names = {
    turn: t("上一轮", "Last turn"),
    uncommitted: t("未提交", "Uncommitted"),
    unstaged: t("未暂存", "Unstaged"),
    staged: t("已暂存", "Staged"),
  };
  const items: MenuItem[] = Object.entries(names).map(([kind, label]) => ({
    label,
    checked: scope?.kind === kind,
    separatorBefore: kind === "uncommitted",
    onSelect: () => onSelect(kind),
  }));
  items.push({
    label: t("已提交", "Commits"),
    separatorBefore: true,
    disabled: !git.commits.length,
    children: git.commits.map((item) => ({
      label: item.label,
      checked: scope?.kind === "commit" && scope.ref === item.ref,
      shortcut: item.date
        ? new Intl.DateTimeFormat(t("zh-CN", "en"), {
            month: "short",
            day: "numeric",
          }).format(new Date(item.date))
        : undefined,
      onSelect: () => onSelect("commit", item.ref),
    })),
  });
  items.push({
    label: t("分支", "Branches"),
    checked: scope?.kind === "branch",
    onSelect: () => onSelect("branch"),
  });
  return (
    <Menu
      popupAlign="start"
      className="review-scope-menu"
      label={t("审查范围", "Review scope")}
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
      label: t("词级差异", "Word diffs"),
      icon: WholeWord,
      checked: words,
      onSelect: toggleWords,
    },
    {
      label: t("忽略空白差异", "Ignore whitespace"),
      icon: EyeOff,
      checked: whitespace,
      onSelect: toggleWhitespace,
    },
  ];
  if (showCopy)
    items.push({
      label: t("复制补丁命令", "Copy patch command"),
      icon: Copy,
      disabled: !canCopy,
      onSelect: copy,
    });
  if (collapse)
    items.push({
      label: allCollapsed
        ? t("展开全部", "Expand all diffs")
        : t("收起全部", "Collapse all diffs"),
      icon: ListCollapse,
      onSelect: collapse,
    });
  return (
    <Menu
      className="review-options-menu"
      label={t("查看选项", "View options")}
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
      label={t("选择分支", "Choose branch")}
      triggerContent={
        <>
          {git.branches.find((item) => item.ref === scope?.ref)?.label ??
            t("选择分支", "Choose branch")}
          <ChevronDown />
        </>
      }
      header={
        <input
          className="review-branch-search"
          aria-label={t("搜索分支", "Search branches")}
          placeholder={t("搜索分支", "Search branches")}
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
          : [{ label: t("没有可选分支", "No branches found"), disabled: true }]
      }
    />
  );
}
