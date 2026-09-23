import { useState } from "react";
import { SegmentedControl, Switch, TextField } from "@modera/ui";
import { SettingsGroup, SettingRow } from "@modera/ui/settings";
export default function Example() {
  const [mode, setMode] = useState("system"),
    [motion, setMotion] = useState(true);
  return (
    <SettingsGroup title="连接方式">
      <SettingRow
        label="网络代理"
        description="使用系统配置，或指定网络出口。"
        detail={
          mode === "custom" ? (
            <TextField label="代理地址" placeholder="http://127.0.0.1:7890" />
          ) : undefined
        }
      >
        <SegmentedControl
          label="代理模式"
          value={mode}
          onValueChange={setMode}
          options={[
            { value: "system", label: "跟随系统" },
            { value: "custom", label: "自定义" },
          ]}
        />
      </SettingRow>
      <SettingRow label="界面动效" htmlFor="settings-motion">
        <Switch
          id="settings-motion"
          label="界面动效"
          checked={motion}
          onCheckedChange={setMotion}
        />
      </SettingRow>
    </SettingsGroup>
  );
}
