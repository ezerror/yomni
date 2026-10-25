import { useState } from "react";
import { Plug } from "@anypal/ui/icons";
import { Input, ModelCard, ModelCardSection, useUi } from "@anypal/ui";
import { Form } from "@anypal/ui/settings";

export default function ModelCardPreview() {
  const en = useUi().locale === "en";
  const [expanded, setExpanded] = useState("swift-text");
  const [enabled, setEnabled] = useState(true);
  const [alias, setAlias] = useState("");
  return <div className="sample-model-list" style={{ width: "min(720px, 100%)" }}>
    <ModelCard id="swift-text" title={alias || "swift-text"} subtitle={alias ? "swift-text" : undefined} icon={<Plug size={18} />} expanded={expanded === "swift-text"} onExpandedChange={(value) => setExpanded(value ? "swift-text" : "")} enabled={enabled} onEnabledChange={setEnabled} onReset={() => setAlias("")} onTest={() => {}} onRemove={() => {}} labels={{ reset: en ? "Reset" : "重置", test: en ? "Test" : "测试", remove: en ? "Remove" : "删除" }}>
      <ModelCardSection title={en ? "Basic settings" : "基础设置"}><Input label={en ? "Display alias" : "显示别名"} value={alias} onChange={setAlias} /></ModelCardSection>
      <ModelCardSection title={en ? "Budgets" : "预算"}><Form columns={2}><Input label={en ? "Context" : "上下文"} type="number" defaultValue="128000" /><Input label={en ? "Output" : "输出"} type="number" defaultValue="32000" /></Form></ModelCardSection>
    </ModelCard>
    <ModelCard id="steady-code" title="steady-code" icon={<Plug size={18} />} expanded={expanded === "steady-code"} onExpandedChange={(value) => setExpanded(value ? "steady-code" : "")} enabled={false} onEnabledChange={() => {}}><div>{en ? "Additional configuration" : "更多配置"}</div></ModelCard>
  </div>;
}
