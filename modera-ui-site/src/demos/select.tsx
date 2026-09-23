import { useState } from "react";
import { Select } from "@modera/ui";
export default function Example() {
  const [value, setValue] = useState("powershell");
  return (
    <div className="demo-stack">
      <Select
        label="默认 Shell"
        value={value}
        onValueChange={setValue}
        options={[
          { value: "powershell", label: "PowerShell" },
          { value: "bash", label: "Git Bash" },
          { value: "cmd", label: "Command Prompt" },
          { value: "unavailable", label: "暂不可用", disabled: true },
        ]}
      />
      <span className="mu-hint">
        选中：{value} · 可用方向键、Enter 和 Esc 操作。
      </span>
    </div>
  );
}
