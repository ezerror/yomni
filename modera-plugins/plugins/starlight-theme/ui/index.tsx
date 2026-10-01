import { useEffect, useState } from "react";
import { Button, Input, Select, UiProvider } from "@modera/ui";
import { SettingsPage, SettingsPanel } from "@modera/ui/settings";
import "@modera/ui/styles.css";
import { frontend, mountPlugin } from "@modera/plugin-sdk/react";

function Preview() {
  const [theme, setTheme] = useState<Awaited<ReturnType<ReturnType<typeof frontend>["snapshot"]>>["theme"]>();
  const [name, setName] = useState("旅行者");
  const [choice, setChoice] = useState("star");
  useEffect(() => {
    let active = true;
    void frontend().snapshot().then(snapshot => { if (active) setTheme(snapshot.theme); }).finally(() => void frontend().ready());
    const unsubscribe = frontend().onThemeChanged(next => setTheme(next));
    return () => { active = false; unsubscribe(); };
  }, []);
  return <UiProvider theme="system" className="starlight-preview">
    <SettingsPage title="星灯主题试验" description="同一主题快照作用于 Modera 宿主和隔离的插件页面。">
      <SettingsPanel title="组件材质" description={`模式：${theme?.mode ?? "加载中"} · 主题：${theme?.pluginId ?? "默认"}`}>
        <div className="starlight-demo">
          <Input label="输入框" value={name} onChange={setName} />
          <Select label="下拉菜单" value={choice} onValueChange={setChoice} options={[{ value: "star", label: "星光" }, { value: "moon", label: "月影" }]} />
          <div className="mu-card mu-card-outlined"><strong>卡片预览</strong><p>查看主题颜色、边框、圆角和阴影。</p><Button onClick={() => setName("已点亮")}>按钮预览</Button></div>
        </div>
      </SettingsPanel>
    </SettingsPage>
  </UiProvider>;
}
mountPlugin(<Preview />);
