import { TaskList } from "@modera/ui/agent";
export default function Example() {
  return (
    <TaskList
      label="工作进度"
      items={[
        { id: "read", label: "阅读项目约定", state: "done" },
        { id: "edit", label: "调整公共组件", state: "running" },
        { id: "verify", label: "验证交互与主题", state: "pending" },
      ]}
    />
  );
}
