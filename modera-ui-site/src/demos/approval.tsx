import { useState } from "react";
import { Button, Switch } from "@modera/ui";
import { ApprovalCard, type ApprovalCardProps } from "@modera/ui/agent";
export default function Example() {
  const [state, setState] = useState<ApprovalCardProps["state"]>("pending"),
    [fail, setFail] = useState(false);
  return (
    <div className="demo-stack">
      <div className="demo-row">
        <label htmlFor="fail-action">模拟动作失败</label>
        <Switch
          id="fail-action"
          label="模拟动作失败"
          checked={fail}
          onCheckedChange={setFail}
        />
        <Button size="sm" onClick={() => setState("pending")}>
          重置演示
        </Button>
      </div>
      <ApprovalCard
        title="允许安装项目依赖？"
        description="工作目录：demo-project。这里只演示决定，不执行任何命令。"
        state={state}
        onDecision={async (decision) => {
          if (fail) throw Error("Demo failure");
          setState(decision === "approve" ? "approved" : "rejected");
        }}
      />
    </div>
  );
}
