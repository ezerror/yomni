import { useState } from "react";
import { Select } from "@modera/ui";
import { ToolResult, LogView, type ToolState } from "@modera/ui/agent";
export default function Example() {
  const [state, setState] = useState<ToolState>("success");
  return (
    <div className="demo-stack">
      <Select
        label="演示执行状态"
        value={state}
        onValueChange={(v) => setState(v as ToolState)}
        options={[
          { value: "pending", label: "等待" },
          { value: "running", label: "执行中" },
          { value: "success", label: "成功" },
          { value: "error", label: "失败" },
          { value: "cancelled", label: "取消" },
        ]}
      />
      <ToolResult
        title="检查项目"
        state={state}
        summary={
          state === "error"
            ? "类型检查未通过：src/app.ts:12 缺少参数。"
            : state === "success"
              ? "类型检查通过，未发现问题。"
              : "正在处理演示任务。"
        }
      >
        <LogView
          text={
            "$ npm run typecheck\n> tsc --noEmit\n" +
            (state === "error" ? "Error: missing argument" : "Done")
          }
        />
      </ToolResult>
    </div>
  );
}
