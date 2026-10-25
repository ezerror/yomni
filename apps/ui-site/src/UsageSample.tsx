import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, RefreshCw } from "@anypal/ui/icons";
import { AreaChart, BarChart, Button, ColumnChart, DonutChart, Tabs, TabsList, TabsTrigger, UsageRankList, UsageStat, type Locale } from "@anypal/ui";
import { TokenActivity } from "@anypal/ui/agent";
import { SettingsPage } from "@anypal/ui/settings";

const end = new Date();
end.setHours(0, 0, 0, 0);
const usageDays = Array.from({ length: 365 }, (_, i) => {
  const day = new Date(end.getTime() - (364 - i) * 86400000);
  const active = i % 11 !== 0 && i % 7 !== 2;
  const factor = active ? 1 : 0;
  const input = Math.round(((Math.sin(i * .63) + 1.8) * 14500 + i * 35) * factor);
  const output = Math.round(((Math.cos(i * .79) + 1.4) * 6100 + i * 13) * factor);
  return { date: day.toISOString().slice(0, 10), input, output, inputTokens: input, outputTokens: output, tokens: input + output, runs: active ? i % 9 + 1 : 0 };
});
const models = [
  { name: "Atlas", share: .42, requests: 486 },
  { name: "North", share: .27, requests: 312 },
  { name: "DeepSeek", share: .19, requests: 221 },
  { name: "Local CLI", share: .12, requests: 137 },
];
const compact = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(2)}M` : value >= 1_000 ? `${(value / 1_000).toFixed(1)}K` : String(value);
export default function UsageSample({ locale }: { locale: Locale }) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const [range, setRange] = useState<7 | 30 | 90 | 365>(30);
  const [page, setPage] = useState(0);
  const [recordsOpen, setRecordsOpen] = useState(true);
  const [refreshed, setRefreshed] = useState(false);
  const days = useMemo(() => usageDays.slice(-range), [range]);
  const input = days.reduce((sum, day) => sum + day.input, 0);
  const output = days.reduce((sum, day) => sum + day.output, 0);
  const total = input + output;
  const requests = days.reduce((sum, day) => sum + day.runs, 0);
  const chartModels = models.map((item) => ({ name: item.name, tokens: Math.round(total * item.share), requests: Math.round(requests * item.share) }));
  const records = days.filter((day) => day.runs).slice().reverse().flatMap((day, index) => [{ date: day.date, model: models[index % models.length]!.name, input: day.input, output: day.output, status: index % 19 === 0 ? "error" : "success" }]);
  const visible = records.slice(page * 10, page * 10 + 10);
  const changeRange = (value: 7 | 30 | 90 | 365) => { setRange(value); setPage(0); };
  return <div className="sample-surface sample-usage"><SettingsPage title={t("用量统计", "Usage statistics")} description={t("跟踪调用的 Token 用量、缓存和请求记录。模拟数据仅用于预览。", "Track token usage, cache activity, and requests. Preview data only.")} actions={<Button variant="outline" size="small" onClick={() => { setRefreshed(true); setTimeout(() => setRefreshed(false), 1500); }}><RefreshCw size={15} />{refreshed ? t("已刷新", "Refreshed") : t("刷新", "Refresh")}</Button>}>
    <Tabs className="sample-usage-filters" variant="quiet" value={String(range)} onValueChange={(value) => changeRange(Number(value) as 7 | 30 | 90 | 365)}><TabsList aria-label={t("日期范围", "Date range")}>{([7,30,90,365] as const).map((value) => <TabsTrigger key={value} value={String(value)}>{value === 365 ? t("全部", "All") : t(`近 ${value} 天`, `Last ${value} days`)}</TabsTrigger>)}</TabsList></Tabs>
    <div className="sample-usage-stats"><UsageStat label={t("缓存命中率", "Cache hit rate")} value="28.6%" /><UsageStat label={t("总 Token", "Total tokens")} value={compact(total)} /><UsageStat label={t("输入 Token", "Input tokens")} value={compact(input)} /><UsageStat label={t("输出 Token", "Output tokens")} value={compact(output)} /><UsageStat label={t("缓存写入", "Cache write")} value={compact(Math.round(input * .12))} /><UsageStat label={t("缓存读取", "Cache read")} value={compact(Math.round(input * .286))} /><UsageStat label={t("请求总数", "Total requests")} value={requests.toLocaleString()} /><UsageStat label={t("成功率", "Success rate")} value="97.8%" detail={t("错误请求：2.2%", "Errors: 2.2%")} /></div>
    <TokenActivity days={usageDays} endDate={usageDays.at(-1)!.date} />
    <div className="sample-usage-charts"><section><h2>{t("按模型消耗统计", "Usage by model")}</h2><DonutChart data={chartModels.map((model) => ({ label: model.name, value: model.tokens }))} centerLabel={t("总 Token", "Total tokens")} /></section><section><h2>{t("Token 使用趋势", "Token usage trend")}</h2><AreaChart data={days.map((day) => ({ label: day.date, value: day.tokens, detail: `${t("输入", "Input")} ${compact(day.input)} · ${t("输出", "Output")} ${compact(day.output)}` }))} unit="Token" /></section></div>
    <div className="sample-usage-details"><section><h2>{t("活动洞察", "Activity insights")}</h2><dl>{[[t("会话数", "Sessions"), Math.round(requests / 3)], [t("请求数", "Requests"), requests], [t("平均 Token", "Average tokens"), compact(Math.round(total / Math.max(1, requests)))], [t("缓存命中率", "Cache hit rate"), "28.6%"], [t("最活跃时段", "Busiest hour"), t("周三 · 14:00", "Wednesday · 14:00")]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></section><section><h2>{t("最常用的插件与工具", "Most-used plugins & tools")}</h2><UsageRankList data={[{ name: t("浏览器", "Browser"), detail: "browser_create", value: "84×" }, { name: t("文件系统", "Files"), detail: "read_file", value: "62×" }, { name: t("终端", "Terminal"), detail: "execute", value: "47×" }, { name: t("搜索", "Search"), detail: "web_search", value: "29×" }]} /></section><section><h2>{t("API 配置分布", "API profile distribution")}</h2><BarChart data={chartModels.map((model) => ({ label: model.name, value: model.tokens }))} /></section><section><h2>{t("推理强度偏好", "Reasoning preference")}</h2><ColumnChart data={[{ label: t("关闭", "Off"), value: 12 }, { label: t("低", "Low"), value: 34 }, { label: t("中", "Medium"), value: 47 }, { label: t("高", "High"), value: 20 }]} /></section></div>
    <section className="sample-usage-section"><div className="sample-usage-section-heading"><h2>{t("模型用量", "Model usage")}</h2><p>{t("按模型统计 Token 消耗。", "Token consumption grouped by model.")}</p></div><div className="sample-usage-table-scroll"><table className="sample-usage-table"><thead><tr><th>{t("模型", "Model")}</th><th>{t("请求", "Requests")}</th><th>{t("输入", "Input")}</th><th>{t("输出", "Output")}</th><th>{t("缓存写入", "Cache W")}</th><th>{t("缓存读取", "Cache R")}</th><th>{t("总量", "Total")}</th></tr></thead><tbody>{chartModels.map((model) => <tr key={model.name}><td>{model.name}</td><td>{model.requests}</td><td>{compact(Math.round(model.tokens * .68))}</td><td>{compact(Math.round(model.tokens * .32))}</td><td>{compact(Math.round(model.tokens * .08))}</td><td>{compact(Math.round(model.tokens * .19))}</td><td>{compact(model.tokens)}</td></tr>)}</tbody></table></div></section>
    <section className="sample-usage-section"><div className="sample-usage-section-heading"><button type="button" className="sample-usage-records-toggle" aria-expanded={recordsOpen} onClick={() => setRecordsOpen(!recordsOpen)}><h2>{t("使用记录", "Usage records")}</h2><span>{recordsOpen ? "⌄" : "›"}</span></button><p>{t("按调用时间查看模型、Token 和状态。", "Review models, tokens, and status by request.")}</p></div>{recordsOpen && <><div className="sample-usage-table-scroll"><table className="sample-usage-table"><thead><tr><th>{t("日期", "Date")}</th><th>{t("模型", "Model")}</th><th>{t("输入", "Input")}</th><th>{t("输出", "Output")}</th><th>{t("总量", "Total")}</th><th>{t("状态", "Status")}</th></tr></thead><tbody>{visible.map((item) => <tr key={item.date}><td>{item.date}</td><td>{item.model}</td><td>{compact(item.input)}</td><td>{compact(item.output)}</td><td>{compact(item.input+item.output)}</td><td><span className={item.status === "success" ? "sample-usage-status-success" : "sample-usage-status-error"}>{item.status === "success" ? t("成功", "Success") : t("错误", "Error")}</span></td></tr>)}</tbody></table></div><div className="sample-usage-pagination"><Button size="icon" variant="quiet" aria-label={t("上一页", "Previous page")} disabled={page === 0} onClick={() => setPage(page-1)}><ChevronLeft size={16} /></Button><span>{page+1} / {Math.max(1, Math.ceil(records.length/10))}</span><Button size="icon" variant="quiet" aria-label={t("下一页", "Next page")} disabled={(page+1)*10 >= records.length} onClick={() => setPage(page+1)}><ChevronRight size={16} /></Button></div></>}</section>
  </SettingsPage></div>;
}
