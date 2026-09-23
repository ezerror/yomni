import { useState } from "react";
import { SegmentedControl } from "@modera/ui";
import { SaveStatus, type SaveState } from "@modera/ui/settings";
export default function Example() {
  const [state, setState] = useState<SaveState>("idle");
  return (
    <div className="demo-stack">
      <SegmentedControl
        label="演示保存状态"
        value={state}
        onValueChange={(v) => setState(v as SaveState)}
        options={[
          { value: "idle", label: "未修改" },
          { value: "saving", label: "保存中" },
          { value: "saved", label: "成功" },
          { value: "error", label: "失败" },
        ]}
      />
      <SaveStatus state={state} />
    </div>
  );
}
