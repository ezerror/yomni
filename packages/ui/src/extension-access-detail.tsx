"use client";
import { useRef, useState, type ReactNode } from "react";
import type { PluginServiceConnection } from "@yomni/contracts";
import type {
  ExtensionAccessCatalogProps,
  ExtensionAccessLabels,
  ExtensionAccessRow,
} from "./extension-access-catalog.js";
import { summarizeOperations } from "./extension-access-summary.js";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  X,
} from "./icons.js";
import { Button } from "./primitives.js";
import { cx } from "./provider.js";
import { SettingsDisclosure } from "./settings.js";
import { Tabs, TabsList, TabsTrigger } from "./tabs.js";
import { Tooltip } from "./tooltip.js";

type Role = "provided" | "requested" | "catalog";
type Group = { id: string; title: string; rows: ExtensionAccessRow[] };
type View = { role: Role; group?: Pick<Group, "id" | "title"> };
interface DetailProps extends ExtensionAccessCatalogProps {
  copy: ExtensionAccessLabels;
  zh: boolean;
  search: ReactNode;
  filters: ReactNode;
  isSearching: boolean;
  reset(): void;
  matches(row: ExtensionAccessRow): boolean;
  help(connection: PluginServiceConnection): string | undefined;
  groupRows(rows: readonly ExtensionAccessRow[]): Group[];
}

function Operation({
  role,
  rows,
  copy,
  zh,
  help,
  reviewContext,
}: Pick<DetailProps, "copy" | "zh" | "help" | "reviewContext"> & {
  role: Role;
  rows: ExtensionAccessRow[];
}) {
  const row = rows[0]!;
  const provided = role === "provided";
  const effects = (row.effects ?? [row.effect]).map((key) => copy.effect[key]);
  const notes = [
    ...new Set(
      [
        ...row.tags.map((tag) => tag.title),
        row.scope && copy.scope[row.scope],
        (row.optional || row.connection?.requirement.optional) && copy.optional,
        row.scope === "filesystem" &&
          row.state === "active" &&
          copy.approvedPaths,
      ].filter(Boolean),
    ),
  ];
  const state =
    row.state === "review" && reviewContext === "install"
      ? copy.preInstall
      : row.connection
        ? copy.connection[row.connection.state]
        : copy.state[row.state];
  const hint = row.connection && help(row.connection);
  const sharedAlias =
    rows.length > 1 &&
    rows.every(
      (op) => op.operationTarget && op.technicalTarget === row.technicalTarget,
    )
      ? row.technicalTarget
      : undefined;
  const description =
    row.description.trim() !== row.title.trim() && row.description;
  return (
    <li className="yomni-extension-access-row" data-access-id={row.id}>
      <details className="access-operation">
        <summary>
          <ChevronRight size={14} aria-hidden />
          <span className="access-operation-name">
            <strong>{row.title}</strong>
            {row.commandVisibility === "private" && (
              <small>{copy.internal}</small>
            )}
            {rows.length > 1 && (
              <small>
                {zh ? rows.length + " 项操作" : rows.length + " operations"}
              </small>
            )}
          </span>
          <span className="access-operation-effects">
            {effects.join(" · ")}
          </span>
          {!provided && (
            <span
              className="yomni-extension-access-state"
              data-state={row.state}
            >
              {state}
            </span>
          )}
        </summary>
        <div className="access-operation-body">
          {description && <p>{description}</p>}
          {row.reason &&
            row.reason !== row.description &&
            row.reason !== row.title && <p>{row.reason}</p>}
          {!provided && (
            <p className="yomni-extension-access-provider">
              <span>{zh ? "提供方" : "Provider"}</span>
              {row.providerName}
            </p>
          )}
          {provided && !!row.declaredBy?.length && (
            <p>
              <span>{zh ? "声明使用" : "Declared by"}</span>
              {row.declaredBy.join(zh ? "、" : ", ")}
            </p>
          )}
          {provided && !!row.serviceClients?.length && (
            <p>
              <span>{zh ? "已连接此服务" : "Connected to this service"}</span>
              {row.serviceClients.join(zh ? "、" : ", ")}
            </p>
          )}
          {!!notes.length && <p>{notes.join(" · ")}</p>}
          {hint && <p data-connection-state={row.connection?.state}>{hint}</p>}
          <SettingsDisclosure
            title={copy.details}
            className="yomni-extension-access-details"
          >
            {sharedAlias && (
              <code className="access-operation-alias">{sharedAlias}</code>
            )}
            {rows.map((op) => (
              <div key={op.id} className="access-operation-target">
                <code>{op.operationTarget ?? op.technicalTarget ?? op.id}</code>
                {!sharedAlias && op.operationTarget && op.technicalTarget && (
                  <code>{op.technicalTarget}</code>
                )}
                {(op.technicalTarget || op.operationTarget) &&
                  op.id !== op.technicalTarget &&
                  op.id !== op.operationTarget && <code>{op.id}</code>}
                {!!op.parameters?.length && (
                  <div className="yomni-extension-access-parameters">
                    <span>{copy.parameters}</span>
                    {op.parameters.map((p) => (
                      <code key={p}>{p}</code>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </SettingsDisclosure>
        </div>
      </details>
    </li>
  );
}

function GroupRelations({
  rows,
  outgoing,
  zh,
}: {
  rows: ExtensionAccessRow[];
  outgoing: boolean;
  zh: boolean;
}) {
  const summary = (names: string[], label: string) => {
    const unique = [...new Set(names.filter(Boolean))];
    if (!unique.length) return null;
    const full = unique.join(zh ? "、" : ", ");
    return (
      <Tooltip content={label + " · " + full}>
        <span className="access-counterparts">
          <span>{label}</span>
          <span>
            {unique.length > 2 ? unique[0] + " +" + (unique.length - 1) : full}
          </span>
        </span>
      </Tooltip>
    );
  };
  const declared = new Set(rows.flatMap((row) => row.declaredBy ?? []));
  const connected = new Set(rows.flatMap((row) => row.serviceClients ?? []));
  const sameClients =
    declared.size > 0 &&
    declared.size === connected.size &&
    [...declared].every((name) => connected.has(name));
  return (
    <span className="access-domain-relations">
      {!outgoing ? (
        summary(
          rows.map((row) => row.providerName),
          zh ? "来自" : "From",
        )
      ) : sameClients ? (
        summary(
          [...declared],
          zh ? "已声明使用并连接" : "Declared and connected",
        )
      ) : (
        <>
          {summary([...declared], zh ? "声明使用" : "Declared by")}
          {summary([...connected], zh ? "已连接" : "Connected")}
        </>
      )}
    </span>
  );
}

export function ExtensionAccessDetail(props: DetailProps) {
  const { zh, copy, groupRows, matches, search, filters, reset, isSearching } =
    props;
  const [view, setView] = useState<View>();
  const [expanded, setExpanded] = useState<Partial<Record<Role, boolean>>>({});
  const origin = useRef<{ role: Role; group?: string | undefined }>({
    role: "provided",
  });
  const root = useRef<HTMLDivElement>(null);
  const overview = zh ? "能力概览" : "Capabilities";
  const back = zh ? "返回概览" : "Back to overview";
  const all = props.catalog.filter(
    (row) => row.commandVisibility !== "private",
  );
  const labels = {
    provided: zh ? "提供的能力" : "Provides",
    requested: zh ? "使用的能力" : "Uses",
    catalog: copy.allOperations,
  };
  const roles = ["provided", "requested"] as const;
  const open = (role: Role, group?: Group) => {
    if (!view) origin.current = { role, group: group?.id };
    setView(
      group ? { role, group: { id: group.id, title: group.title } } : { role },
    );
    requestAnimationFrame(() => {
      const button = root.current?.querySelector<HTMLButtonElement>(
        ".access-overview-back",
      );
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: "nearest" });
    });
  };
  const goBack = () => {
    reset();
    setView(undefined);
    requestAnimationFrame(() => {
      const { role, group } = origin.current;
      const direction = root.current?.querySelector<HTMLElement>(
        '[data-access-role="' + role + '"]',
      );
      const target =
        group && direction
          ? [
              ...direction.querySelectorAll<HTMLButtonElement>(
                "[data-access-group]",
              ),
            ].find((el) => el.dataset.accessGroup === group)
          : undefined;
      (
        target ??
        direction?.querySelector<HTMLButtonElement>(
          ".access-direction-title",
        ) ??
        root.current?.querySelector<HTMLButtonElement>(".access-directory")
      )?.focus();
    });
  };
  const summary = (role: (typeof roles)[number]) => {
    const items = props[role].filter(matches);
    const groups = groupRows(items).sort(
      (a, b) => b.rows.length - a.rows.length,
    );
    const limit = 3;
    const hasMore = !isSearching && groups.length > limit;
    const visibleGroups =
      hasMore && !expanded[role] ? groups.slice(0, limit) : groups;
    return (
      <div data-access-role={role} className="access-direction" key={role}>
        <Button
          variant="quiet"
          className="access-direction-title"
          onClick={() => open(role)}
          disabled={!items.length}
        >
          <span className="access-direction-mark">
            <ArrowUpRight size={16} />
          </span>
          <strong>{labels[role]}</strong>
          <span className="access-role-total">{items.length}</span>
          <ChevronRight size={15} />
        </Button>
        <div className="access-branches">
          {visibleGroups.map((group) => {
            const effects = [
              ...new Set(
                group.rows.flatMap((row) => row.effects ?? [row.effect]),
              ),
            ];
            return (
              <Button
                className="access-domain"
                variant="quiet"
                key={group.id}
                data-access-group={group.id}
                onClick={() => open(role, group)}
              >
                <span className="access-branch" aria-hidden="true" />
                <strong>{group.title}</strong>
                <span className="access-domain-effects">
                  {effects.map((effect) => copy.effect[effect]).join(" · ")}
                </span>
                <GroupRelations
                  rows={group.rows}
                  outgoing={role === "provided"}
                  zh={zh}
                />
                <span className="access-domain-total">{group.rows.length}</span>
                <ChevronRight size={14} />
              </Button>
            );
          })}
        </div>
        {hasMore && (
          <Button
            variant="quiet"
            size="small"
            className="access-more"
            aria-expanded={!!expanded[role]}
            onClick={() =>
              setExpanded((state) => ({ ...state, [role]: !state[role] }))
            }
          >
            {expanded[role]
              ? zh
                ? "收起"
                : "Show less"
              : zh
                ? "展开其余 " + (groups.length - limit) + " 个分类"
                : "Show " +
                  (groups.length - limit) +
                  (groups.length === limit + 1
                    ? " more category"
                    : " more categories")}
            {expanded[role] ? (
              <ChevronUp size={13} />
            ) : (
              <ChevronDown size={13} />
            )}
          </Button>
        )}
        {!groups.length && (
          <p className="access-none">
            {isSearching ? copy.empty : zh ? "暂无声明" : "No declarations"}
          </p>
        )}
      </div>
    );
  };
  const source = !view ? [] : view.role === "catalog" ? all : props[view.role];
  const visible = source.filter(
    (row) => (!view?.group || row.group.id === view.group.id) && matches(row),
  );
  return (
    <div
      className={cx("yomni-extension-access-catalog", props.className)}
      ref={root}
      data-view="detail"
      onKeyDown={(event) => {
        if (
          view &&
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          event.stopPropagation();
          event.preventDefault();
          goBack();
        }
      }}
    >
      {!view ? (
        <>
          <div className="access-overview-heading">
            <h3>{overview}</h3>
            {search}
            <Button
              className="access-directory"
              variant="quiet"
              size="small"
              onClick={() => open("catalog")}
            >
              {copy.allOperations}
              <ChevronRight size={14} />
            </Button>
          </div>
          <div className="access-directions">{roles.map(summary)}</div>
        </>
      ) : (
        <>
          <div className="access-navigation">
            <Button
              className="access-overview-back"
              variant="quiet"
              size="small"
              onClick={goBack}
            >
              <ArrowLeft size={14} />
              {back}
            </Button>
            <Tabs
              variant="underline"
              size="small"
              value={view.role}
              onValueChange={(role) => {
                reset();
                setView({ role: role as Role });
              }}
            >
              <TabsList aria-label={overview}>
                {roles.map((role) => (
                  <TabsTrigger
                    key={role}
                    value={role}
                    count={props[role].length}
                  >
                    {labels[role]}
                  </TabsTrigger>
                ))}
                <TabsTrigger value="catalog">{copy.allOperations}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          <div className="yomni-extension-access-toolbar">
            {view.group && (
              <Tooltip content={zh ? "清除领域筛选" : "Clear category filter"}>
                <Button
                  variant="outline"
                  size="small"
                  className="access-current-domain"
                  onClick={() => setView({ role: view.role })}
                >
                  {view.group.title}
                  <X size={12} />
                </Button>
              </Tooltip>
            )}
            {filters}
            {search}
          </div>
          <div
            data-access-role={view.role}
            key={view.role}
            aria-label={labels[view.role]}
          >
            {groupRows(visible).map((group) => (
              <div
                className="yomni-extension-access-group"
                key={group.id}
                data-access-group={group.id}
              >
                <div className="yomni-extension-access-group-heading">
                  <h4>{group.title}</h4>
                  <span className="yomni-extension-access-count">
                    {group.rows.length}
                  </span>
                </div>
                <ul className="yomni-extension-access-list">
                  {summarizeOperations(group.rows).map((rows) => (
                    <Operation
                      key={rows[0]!.id}
                      role={view.role}
                      rows={rows}
                      copy={copy}
                      zh={zh}
                      help={props.help}
                      reviewContext={props.reviewContext}
                    />
                  ))}
                </ul>
              </div>
            ))}
            {!visible.length && (
              <p role="status" className="yomni-extension-access-empty">
                {copy.empty}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
