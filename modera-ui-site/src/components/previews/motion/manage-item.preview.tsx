import { useState } from "react";
import { Blocks, Plug, Sparkles } from "@modera/ui/icons";
import { Button, ManageItem, useUi } from "@modera/ui";

export default function ManageItemPreview() {
  const en = useUi().locale === "en";
  const [plugin, setPlugin] = useState(true);
  const [server, setServer] = useState(false);
  return <div className="demo-stack">
    <ManageItem icon={<Blocks size={18} />} title={en ? "Workspace Tools" : "工作区工具"} description={en ? "File and project actions" : "文件与项目操作"} badge="PLUGIN" enabled={plugin} onEnabledChange={setPlugin} onOpen={() => {}} />
    <ManageItem icon={<Plug size={18} />} title="Local MCP" description="http://127.0.0.1:3001" badge="MCP" enabled={server} onEnabledChange={setServer} />
    <ManageItem variant="row" icon={<Sparkles size={18} />} title={en ? "Review Skill" : "审阅技能"} description={en ? "Review changes before publishing" : "发布前审阅变更"} actions={<Button size="small">{en ? "Details" : "详情"}</Button>} />
  </div>;
}
