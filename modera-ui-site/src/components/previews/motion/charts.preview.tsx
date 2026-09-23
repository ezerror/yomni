import { AreaChart, BarChart, ColumnChart, DonutChart, useUi } from "@modera/ui";

const data = Array.from({ length: 14 }, (_, i) => ({ label: `2026-09-${String(i+1).padStart(2, "0")}`, value: 16000 + Math.round((Math.sin(i*.9)+1)*9000) }));
const models = [{ label: "Atlas", value: 430000 }, { label: "North", value: 280000 }, { label: "DeepSeek", value: 190000 }];
export default function UsageChartsPreview() {
  const en = useUi().locale === "en";
  return <div className="demo-stack"><div className="sample-usage-charts"><section><h2>{en ? "Area chart" : "面积趋势图"}</h2><AreaChart data={data} unit="Token" /></section><section><h2>{en ? "Donut chart" : "环形占比图"}</h2><DonutChart data={models} centerLabel={en ? "Total" : "总量"} /></section></div><div className="sample-usage-charts"><section><h2>{en ? "Bar chart" : "横向占比图"}</h2><BarChart data={models} /></section><section><h2>{en ? "Column chart" : "柱状占比图"}</h2><ColumnChart data={models} /></section></div></div>;
}
