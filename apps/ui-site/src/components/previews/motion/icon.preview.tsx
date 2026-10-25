import { Compass, PanelRight, Settings } from "@anypal/ui/icons";
import { Icon, useUi } from "@anypal/ui";

export default function IconPreview() {
  const en = useUi().locale === "en";
  return <div className="demo-stack">
    <div className="demo-inline"><Icon size="small"><Compass size={18} /></Icon><Icon size="medium"><Compass size={22} /></Icon><Icon size="large"><Compass size={32} /></Icon></div>
    <div className="demo-inline"><Icon size="medium" tint="soft"><Settings size={21} /></Icon><Icon size="medium" tint="normal"><Settings size={21} /></Icon><Icon size="medium" tint="strong"><Settings size={21} /></Icon></div>
    <div className="demo-inline"><Icon variant="tag" label={en ? "Sidebar" : "侧边栏"}><PanelRight size={15} /></Icon><Icon variant="tag" label={en ? "Settings page" : "设置页面"}><Settings size={15} /></Icon></div>
  </div>;
}
