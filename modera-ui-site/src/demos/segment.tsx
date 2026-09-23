import { useState } from "react";
import { SegmentedControl } from "@modera/ui";
export default function Example() {
  const [value, setValue] = useState("system");
  return (
    <SegmentedControl
      label="代理模式"
      value={value}
      onValueChange={setValue}
      options={[
        { value: "system", label: "跟随系统" },
        { value: "custom", label: "自定义" },
      ]}
    />
  );
}
