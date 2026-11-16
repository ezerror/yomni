import React, { useState } from "react";
import {
  Button,
  Input,
  Select,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
} from "@yomni/ui";
import { Plus, Trash2 } from "@yomni/ui/icons";
import {
  conditionCases,
  conditionElseId,
  topologicalOrder,
  type WorkflowConditionCase,
  type WorkflowGraph,
  type WorkflowNode,
} from "../src/graph";
import type { NodeState } from "../src/store";
import { workflowText } from "./i18n";

export function ConditionSettings({
  node,
  graph,
  state,
  locale,
  readOnly = false,
  onChange,
  onMessage,
}: {
  node: WorkflowNode;
  graph: WorkflowGraph;
  state?: NodeState;
  locale: string;
  readOnly?: boolean;
  onChange(graph: WorkflowGraph): void;
  onMessage(message: string): void;
}) {
  const t = workflowText(locale);
  const [tab, setTab] = useState("settings");
  const cases = conditionCases(node.condition);
  const incoming = graph.edges.find((item) => item.target === node.id);
  const writeCases = (next: WorkflowConditionCase[]) => {
    const ids = new Set([...next.map((item) => item.id), "else"]);
    onChange({
      ...graph,
      nodes: graph.nodes.map((item) =>
        item.id === node.id ? { ...item, condition: { cases: next } } : item,
      ),
      edges: graph.edges.filter(
        (item) => item.source !== node.id || ids.has(item.when ?? ""),
      ),
    });
    onMessage("");
  };
  const change = (id: string, patch: Partial<WorkflowConditionCase>) =>
    writeCases(
      cases.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  const connect = (when: string, target: string) => {
    const edges = graph.edges.filter(
      (item) => item.source !== node.id || item.when !== when,
    );
    if (target !== "none") {
      if (
        graph.nodes.find((item) => item.id === target)?.kind === "condition" &&
        edges.some((item) => item.target === target)
      ) {
        onMessage(
          t(
            "A condition accepts one previous task.",
            "条件节点只能连接一个前置任务。",
          ),
        );
        return;
      }
      edges.push({ source: node.id, target, when, delayMs: 0 });
    }
    const next = { ...graph, edges };
    try {
      topologicalOrder(next);
      onChange(next);
      onMessage("");
    } catch {
      onMessage(
        t(
          "This connection would create a cycle. Choose another task.",
          "此连线会形成循环依赖，请选择其他任务。",
        ),
      );
    }
  };
  const chosen = state?.branchId;
  const chosenIndex = cases.findIndex((item) => item.id === chosen);
  const chosenLabel =
    chosen === conditionElseId(node.condition)
      ? "ELSE"
      : chosenIndex === 0
        ? "IF"
        : chosenIndex > 0
          ? `ELIF ${chosenIndex}`
          : "";
  if (readOnly || tab === "run")
    return (
      <div className="yomni-wf-condition-settings">
        {!readOnly && (
          <ConditionTabs tab={tab} setTab={setTab} locale={locale} />
        )}
        <div className="yomni-wf-condition-last-run">
          {chosenLabel ? (
            <>
              <strong>
                {t("Matched", "命中")}: {chosenLabel}
              </strong>
              {state?.finishedAt && (
                <time>{new Date(state.finishedAt).toLocaleString(locale)}</time>
              )}
              <pre>{state?.handoff}</pre>
            </>
          ) : (
            <p>{t("No run yet", "尚无运行记录")}</p>
          )}
        </div>
      </div>
    );
  return (
    <div className="yomni-wf-condition-settings">
      <ConditionTabs tab={tab} setTab={setTab} locale={locale} />
      {cases.map((entry, index) => (
        <section className="yomni-wf-condition-case" key={entry.id}>
          <div className="yomni-wf-condition-case-head">
            <strong>{index === 0 ? "IF" : `ELIF ${index}`}</strong>
            {cases.length > 1 && (
              <Tooltip content={t("Remove condition", "移除条件")}>
                <Button
                  size="icon"
                  variant="quiet"
                  aria-label={`${t("Remove condition", "移除条件")} ${index + 1}`}
                  onClick={() =>
                    writeCases(cases.filter((item) => item.id !== entry.id))
                  }
                >
                  <Trash2 size={14} />
                </Button>
              </Tooltip>
            )}
          </div>
          <label className="yomni-wf-field">
            <span>{t("Compare", "比较内容")}</span>
            <Select
              label={t("Compare", "比较内容")}
              value={entry.field}
              options={[
                {
                  value: "output",
                  label: t("Previous output", "前置节点输出"),
                },
                {
                  value: "exitCode",
                  label: t("Script exit code", "脚本退出码"),
                  disabled:
                    graph.nodes.find((item) => item.id === incoming?.source)
                      ?.kind !== "script",
                },
              ]}
              onValueChange={(value) =>
                change(entry.id, {
                  field: value as "output" | "exitCode",
                  operator: value === "exitCode" ? "equals" : entry.operator,
                })
              }
            />
          </label>
          <Select
            label={t("Comparison", "比较方式")}
            value={entry.operator}
            options={[
              { value: "equals", label: t("Equals", "等于") },
              { value: "notEquals", label: t("Does not equal", "不等于") },
              ...(entry.field === "exitCode"
                ? []
                : [
                    { value: "contains", label: t("Contains", "包含") },
                    {
                      value: "notContains",
                      label: t("Does not contain", "不包含"),
                    },
                  ]),
            ]}
            onValueChange={(value) =>
              change(entry.id, {
                operator: value as WorkflowConditionCase["operator"],
              })
            }
          />
          <Input
            label={t("Value", "比较值")}
            value={entry.value}
            onChange={(value) => change(entry.id, { value })}
          />
        </section>
      ))}
      <Button
        size="small"
        variant="outline"
        disabled={cases.length >= 8}
        onClick={() => {
          let index = 1;
          while (cases.some((item) => item.id === `case-${index}`)) index++;
          writeCases([
            ...cases,
            {
              id: `case-${index}`,
              field: "output",
              operator: "contains",
              value: "",
            },
          ]);
        }}
      >
        <Plus size={14} />
        {t("Add condition", "添加条件")}
      </Button>
      {[
        ...cases.map((item, index) => ({
          id: item.id,
          label: index === 0 ? "IF" : `ELIF ${index}`,
        })),
        { id: conditionElseId(node.condition), label: "ELSE" },
      ].map((branch) => (
        <label className="yomni-wf-field" key={branch.id}>
          <span>{branch.label}</span>
          <Select
            label={`${branch.label} ${t("next task", "后续任务")}`}
            value={
              graph.edges.find(
                (item) => item.source === node.id && item.when === branch.id,
              )?.target ?? "none"
            }
            options={[
              { value: "none", label: t("No next task", "不连接后续任务") },
              ...graph.nodes
                .filter(
                  (item) => item.id !== node.id && item.kind !== "trigger",
                )
                .map((item) => ({ value: item.id, label: item.label })),
            ]}
            onValueChange={(value) => connect(branch.id, value)}
          />
        </label>
      ))}
    </div>
  );
}

function ConditionTabs({
  tab,
  setTab,
  locale,
}: {
  tab: string;
  setTab(value: string): void;
  locale: string;
}) {
  const t = workflowText(locale);
  return (
    <Tabs variant="underline" size="small" value={tab} onValueChange={setTab}>
      <TabsList aria-label={t("Condition details", "条件详情")}>
        <TabsTrigger value="settings">{t("Settings", "设置")}</TabsTrigger>
        <TabsTrigger value="run">{t("Last run", "上次运行")}</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
