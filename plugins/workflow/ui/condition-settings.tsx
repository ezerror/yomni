import React, { useState } from "react";
import { Button, Input } from "@anypal/ui";
import { ChevronDown, Plus, Trash2 } from "@anypal/ui/icons";
import {
  conditionCases, topologicalOrder,
  type WorkflowConditionCase, type WorkflowGraph, type WorkflowNode,
} from "../src/graph";
import type { NodeState } from "../src/store";

type Props = {
  node: WorkflowNode;
  graph: WorkflowGraph;
  state?: NodeState;
  onChange(graph: WorkflowGraph): void;
  onMessage(message: string): void;
};

const defaultRule = (): Omit<WorkflowConditionCase, "id"> => ({ field: "output", operator: "contains", value: "" });

export function ConditionSettings({ node, graph, state, onChange, onMessage }: Props) {
  const [tab, setTab] = useState<"settings" | "run">("settings");
  const [expandedCaseId, setExpandedCaseId] = useState<string | null>(null);
  const legacy = Boolean(node.condition && !("cases" in node.condition));
  const cases = conditionCases(node.condition).map((item) => legacy ? { ...item, id: "case-1" } : item);
  const outgoing = graph.edges.filter((edge) => edge.source === node.id);
  const incoming = graph.edges.find((edge) => edge.target === node.id);
  const modernEdges = () => graph.edges.map((edge) => edge.source !== node.id || !legacy ? edge : {
    ...edge, when: edge.when === "true" ? "case-1" : edge.when === "false" ? "else" : edge.when,
  });
  const writeCases = (nextCases: WorkflowConditionCase[]) => {
    const ids = new Set([...nextCases.map((item) => item.id), "else"]);
    onChange({
      ...graph,
      nodes: graph.nodes.map((item) => item.id === node.id ? { ...item, condition: { cases: nextCases } } : item),
      edges: modernEdges().filter((edge) => edge.source !== node.id || ids.has(edge.when ?? "")),
    });
    onMessage("");
  };
  const updateCase = (id: string, patch: Partial<WorkflowConditionCase>) =>
    writeCases(cases.map((item) => item.id === id ? { ...item, ...patch } : item));
  const addCase = () => {
    if (cases.length >= 8) { onMessage("最多可添加 8 个条件分支。"); return; }
    let number = 1;
    while (cases.some((item) => item.id === `case-${number}`)) number++;
    const id = `case-${number}`;
    writeCases([...cases, { id, ...defaultRule() }]);
    setExpandedCaseId(id);
  };
  const sourceWhen = (id: string) => legacy ? (id === "else" ? "false" : "true") : id;
  const changeTarget = (id: string, target: string) => {
    const edges = modernEdges().filter((edge) => edge.source !== node.id || edge.when !== id);
    if (target) {
      const targetNode = graph.nodes.find((item) => item.id === target);
      if (targetNode?.kind === "condition" && edges.some((edge) => edge.target === target)) {
        onMessage("判断节点只能连接一个前置节点。"); return;
      }
      edges.push({ source: node.id, target, when: id, delayMs: 0 });
    }
    const next = { ...graph, nodes: graph.nodes.map((item) => item.id === node.id ? { ...item, condition: { cases } } : item), edges };
    try { topologicalOrder(next); onChange(next); onMessage(""); }
    catch { onMessage("无法连接：这会形成循环依赖。"); }
  };
  const chosen = state?.branchId ?? (state?.branchResult === undefined ? undefined : state.branchResult ? "true" : "false");
  const chosenLabel = chosen === "else" || chosen === "false" ? "ELSE" : chosen === "true" ? "IF" : cases.findIndex((item) => item.id === chosen) === 0 ? "IF" : chosen ? "ELIF" : "";

  return <div className="pal-wf-condition-settings">
    <Input label="节点说明" hideLabel placeholder="添加描述..." value={node.description} onChange={(description) => onChange({ ...graph, nodes: graph.nodes.map((item) => item.id === node.id ? { ...item, description } : item) })} />
    <div className="pal-wf-condition-tabs" role="tablist" aria-label="条件节点详情">
      <button type="button" role="tab" aria-selected={tab === "settings"} onClick={() => setTab("settings")}>设置</button>
      <button type="button" role="tab" aria-selected={tab === "run"} onClick={() => setTab("run")}>上次运行</button>
    </div>
    {tab === "run" ? <div className="pal-wf-condition-last-run">{chosen ? <><strong>命中 {chosenLabel}</strong><span>{state?.finishedAt ? new Date(state.finishedAt).toLocaleString() : ""}</span><pre>{state?.handoff ?? ""}</pre></> : <p>尚无运行记录</p>}</div> : <>
      <div className="pal-wf-condition-section-label">IF / ELIF</div>
      {cases.map((entry, index) => <section className="pal-wf-condition-case" key={entry.id}>
        <div className="pal-wf-condition-case-head"><button type="button" className="pal-wf-condition-case-toggle" aria-expanded={expandedCaseId === entry.id} onClick={() => setExpandedCaseId((current) => current === entry.id ? null : entry.id)}><span><strong>{index === 0 ? "IF" : "ELIF"}</strong><small>CASE {index + 1}</small><em>{entry.field === "exitCode" ? "退出码" : "输出"} {entry.operator === "equals" ? "等于" : entry.operator === "notEquals" ? "不等于" : entry.operator === "contains" ? "包含" : "不包含"} {entry.value || "待设置"}</em></span><ChevronDown size={13} /></button>{cases.length > 1 && <Button size="icon" variant="quiet" aria-label={`删除条件 ${index + 1}`} onClick={() => writeCases(cases.filter((item) => item.id !== entry.id))}><Trash2 size={14} /></Button>}</div>
        {expandedCaseId === entry.id && <div className="pal-wf-condition-rule">
          <label className="pal-wf-editor-select">比较内容<select value={entry.field} onChange={(event) => updateCase(entry.id, { field: event.target.value as "output" | "exitCode", operator: event.target.value === "exitCode" ? "equals" : entry.operator })}><option value="output">前置节点输出</option><option value="exitCode" disabled={graph.nodes.find((item) => item.id === incoming?.source)?.kind !== "script"}>脚本退出码</option></select></label>
          <label className="pal-wf-editor-select">比较方式<select value={entry.operator} onChange={(event) => updateCase(entry.id, { operator: event.target.value as WorkflowConditionCase["operator"] })}><option value="equals">等于</option><option value="notEquals">不等于</option>{entry.field !== "exitCode" && <><option value="contains">包含</option><option value="notContains">不包含</option></>}</select></label>
          <Input label="比较值" value={entry.value} onChange={(value) => updateCase(entry.id, { value })} />
        </div>}
      </section>)}
      <Button size="small" variant="secondary" className="pal-wf-condition-add" onClick={addCase} disabled={cases.length >= 8}><Plus size={14} />添加 ELIF</Button>
      <div className="pal-wf-condition-else"><strong>ELSE</strong><p>以上条件均未命中时执行</p></div>
      <div className="pal-wf-condition-section-label">下一步</div>
      {[...cases.map((item, index) => ({ id: item.id, label: index === 0 ? "IF" : `ELIF ${index}` })), { id: "else", label: "ELSE" }].map((branch) => {
        const target = outgoing.find((edge) => edge.when === sourceWhen(branch.id))?.target ?? "";
        return <label key={branch.id} className="pal-wf-condition-next"><span>{branch.label}</span><select value={target} onChange={(event) => changeTarget(branch.id, event.target.value)}><option value="">选择下一个节点</option>{graph.nodes.filter((item) => item.id !== node.id).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>;
      })}
      <details className="pal-wf-condition-properties"><summary>节点属性</summary><Input label="节点名称" value={node.label} onChange={(label) => onChange({ ...graph, nodes: graph.nodes.map((item) => item.id === node.id ? { ...item, label } : item) })} /></details>
    </>}
  </div>;
}
