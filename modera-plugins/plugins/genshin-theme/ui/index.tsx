import { useEffect, useState } from "react";
import { Button, Input, Select, UiProvider } from "@modera/ui";
import { SettingsPage, SettingsPanel } from "@modera/ui/settings";
import "@modera/ui/styles.css";
import { frontend, mountPlugin } from "@modera/plugin-sdk/react";

function Preview() {
  const [mode, setMode] = useState("加载中");
  const [name, setName] = useState("旅行者");
  const [region, setRegion] = useState("sky");
  useEffect(() => {
    let active = true;
    void frontend().snapshot().then(snapshot => { if (active) setMode(snapshot.theme?.mode ?? "默认"); }).finally(() => void frontend().ready());
    const unsubscribe = frontend().onThemeChanged(theme => setMode(theme.mode));
    return () => { active = false; unsubscribe(); };
  }, []);
  return <UiProvider theme="system" className="adventure-preview">
    <SettingsPage title="幻想冒险主题" description={`当前模式：${mode}。这里的控件与 Modera 主界面使用同一套主题值。`}>
      <SettingsPanel title="风景与组件" description="原创背景图、输入、选择、按钮和卡片预览">
        <div className="adventure-landscape" role="img" aria-label="云海与浮岛的原创幻想风景" />
        <div className="adventure-grid">
          <Input label="旅者称呼" value={name} onChange={setName} />
          <Select label="探索区域" value={region} onValueChange={setRegion} options={[{ value: "sky", label: "云海" }, { value: "valley", label: "山谷" }]} />
          <div className="mu-card mu-card-outlined"><strong>任务卡片</strong><p>金色描边与柔和纸面</p><Button onClick={() => setName("已出发")}>开始探索</Button></div>
        </div>
      </SettingsPanel>
    </SettingsPage>
  </UiProvider>;
}
mountPlugin(<Preview />);
