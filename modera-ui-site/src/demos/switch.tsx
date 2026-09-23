import { useState } from "react";
import { Switch } from "@modera/ui";
export default function Example() {
  const [checked, setChecked] = useState(true);
  return (
    <div className="demo-row">
      <label htmlFor="demo-motion">界面动效</label>
      <Switch
        id="demo-motion"
        label="界面动效"
        checked={checked}
        onCheckedChange={setChecked}
      />
      <span className="mu-hint">{checked ? "已开启" : "已关闭"}</span>
    </div>
  );
}
