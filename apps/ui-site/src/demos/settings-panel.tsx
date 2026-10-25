import { useState } from "react";
import { Input, Tabs, TabsList, TabsTrigger, Select, Switch, useUi } from "@anypal/ui";
import { Form, FormItem, SettingsPanel } from "@anypal/ui/settings";
export default function Demo() {
  const [proxy, setProxy] = useState(false);
  const [engine, setEngine] = useState("bing");
  const [mode, setMode] = useState("system");
  const [density, setDensity] = useState("comfortable");
  const en = useUi().locale === "en";
  const search = en ? "Search engine" : "搜索引擎";
  return <div className="demo-panel-variants">
    <div><p className="demo-variant-label">card</p><SettingsPanel title={en ? "Connection and search" : "连接与搜索"} description={en ? "Control network routing, search source and wait time." : "控制网络出口、默认搜索来源和等待时间。"}>
      <Form columns={2}>
      <FormItem variant="inline" span="full" label={en ? "Custom HTTP proxy" : "自定义 HTTP 代理"} description={en ? "Uses the system proxy when disabled" : "关闭时自动继承系统代理"}><Switch label={en ? "Custom HTTP proxy" : "自定义 HTTP 代理"} checked={proxy} onCheckedChange={setProxy} /></FormItem>
      <FormItem span="full" label={en ? "Proxy URL" : "代理地址"}><Input label={en ? "Proxy URL" : "代理地址"} hideLabel placeholder="http://127.0.0.1:7890" disabled={!proxy} /></FormItem>
      <FormItem label={search}><Select label={search} value={engine} onValueChange={setEngine} options={[{ value: "bing", label: "Bing" }, { value: "duckduckgo", label: "DuckDuckGo" }]} /></FormItem><FormItem label={en ? "Search timeout (seconds)" : "搜索超时（秒）"}><Input label={en ? "Search timeout (seconds)" : "搜索超时（秒）"} hideLabel type="number" defaultValue={30} /></FormItem>
      </Form>
    </SettingsPanel></div>
    <div><p className="demo-variant-label">preferences</p><SettingsPanel title={en ? "DISPLAY" : "显示"} variant="preferences">
      <Form><FormItem variant="inline" label={en ? "Color mode" : "颜色模式"} description={en ? "Follow the system or choose a fixed mode." : "明暗随环境切换，也可固定偏好。"}>
        <Tabs value={mode} onValueChange={setMode} variant="segment"><TabsList aria-label={en ? "Color mode" : "颜色模式"}><TabsTrigger value="system">{en ? "System" : "跟随系统"}</TabsTrigger><TabsTrigger value="light">{en ? "Light" : "浅色"}</TabsTrigger><TabsTrigger value="dark">{en ? "Dark" : "深色"}</TabsTrigger></TabsList></Tabs>
      </FormItem>
      <FormItem variant="inline" label={en ? "Interface density" : "界面密度"} description={en ? "Adjust spacing between rows." : "调整设置行的间距。"}>
        <Tabs value={density} onValueChange={setDensity} variant="segment"><TabsList aria-label={en ? "Interface density" : "界面密度"}><TabsTrigger value="comfortable">{en ? "Comfortable" : "舒适"}</TabsTrigger><TabsTrigger value="compact">{en ? "Compact" : "紧凑"}</TabsTrigger></TabsList></Tabs>
      </FormItem></Form>
    </SettingsPanel></div>
  </div>;
}
