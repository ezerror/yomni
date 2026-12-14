import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, RefreshCw } from "@yomni/ui/icons";
import {
  BarChart,
  Button,
  ColumnChart,
  DialogNotice,
  Tabs,
  TabsList,
  TabsTrigger,
  UiProvider,
  UsageRankList,
  UsageStat,
  formatUsageValue,
  type UsageValue,
} from "@yomni/ui";
import { Dialog } from "@yomni/ui/dialog";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { Wrench } from "@yomni/ui/icons";
import { SettingsTrend, SettingsShare } from "@yomni/ui/settings";
import { TokenActivity } from "@yomni/ui/agent";
import {
  SettingsPage,
  SettingsDisclosure,
  SettingsPanel,
} from "@yomni/ui/settings";
import "@yomni/ui/styles.css";
import "./usage-extra.css";
import { mountPlugin, usePluginSnapshot } from "@yomni/plugin-sdk/react";
import { yomni } from "@yomni/plugin-sdk";

import type { Rates } from "../src/valuation";

interface Day {
  value: UsageValue;
  durationMs: number;
  date: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  runs: number;
}
interface Ranked {
  value: UsageValue;
  rates?: Rates;
  name: string;
  tokens: number;
  runs: number;
}
interface Data {
  value: UsageValue;
  priceSource: string;
  totalTokens: number;
  peakTokens: number;
  longestDurationMs: number;
  currentStreak: number;
  longestStreak: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  runs: number;
  sessions: number;
  totalDurationMs: number;
  averageTokens: number;
  cacheHitRate: number;
  busiestHour: number;
  busiestWeekday: number;
  daily: Day[];
  models: Ranked[];
  profiles: Ranked[];
  efforts: { name: string; runs: number }[];
  tools: { owner: string; tool: string; runs: number }[];
}
const compact = (value: number, locale: string) =>
  new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
const friendly = (value: string) => value.replace(/[_\.]/g, " ");
const effortName = (value: string, zh: boolean) =>
  ({
    unknown: zh ? "未指定" : "Unspecified",
    none: zh ? "关闭" : "Off",
    minimal: zh ? "最小" : "Minimal",
    low: zh ? "低" : "Low",
    medium: zh ? "中" : "Medium",
    high: zh ? "高" : "High",
    xhigh: zh ? "极高" : "Extra high",
  })[value] ?? friendly(value);
const profileName = (name: string, zh: boolean) =>
  /^[0-9a-f-]{16,}$/i.test(name)
    ? zh
      ? "历史配置"
      : "Legacy profile"
    : name === "default"
      ? zh
        ? "默认配置"
        : "Default profile"
      : name;
const time = (ms: number, zh: boolean) => {
  const minutes = Math.floor(ms / 60000),
    hours = Math.floor(minutes / 60);
  return hours
    ? zh
      ? `${hours} 小时 ${minutes % 60} 分`
      : `${hours}h ${minutes % 60}m`
    : zh
      ? `${minutes} 分钟`
      : `${minutes}m`;
};
function UsageSettings() {
  const { snapshot, error } = usePluginSnapshot();
  const [data, setData] = useState<Data>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [range, setRange] = useState<7 | 30 | 90 | 365>(30);
  const [modelPage, setModelPage] = useState(0);
  const locale = snapshot?.locale || "zh-CN",
    zh = locale.startsWith("zh");
  const t = (a: string, b: string) => (zh ? a : b);
  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      setData(await yomni.command.execute<Data>("yomni.usage.snapshot", {}));
    } catch (cause) {
      setLoadError(String(cause));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void yomni.ready().catch(() => {});
  }, []);
  useEffect(() => {
    if (snapshot) void refresh();
  }, [snapshot, refresh]);
  const [selected, inspect] = useState<{
    name: string;
    rows: [string, string][];
  } | null>(null);
  const [dimension, setDimension] = useState("models");
  const days = useMemo(() => {
    const byDate = new Map(data?.daily.map((d) => [d.date, d]));
    const now = new Date();
    return Array.from({ length: range }, (_, i) => {
      const d = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - range + 1 + i,
      );
      const date = [
        d.getFullYear(),
        String(d.getMonth() + 1).padStart(2, "0"),
        String(d.getDate()).padStart(2, "0"),
      ].join("-");
      return (
        byDate.get(date) ?? {
          date,
          value: { usd: 0, priced: 0, unpriced: 0 },
          durationMs: 0,
          runs: 0,
          tokens: 0,
          inputTokens: 0,
          outputTokens: 0,
        }
      );
    });
  }, [data?.daily, range]);
  const priceLabel = t("API 估值", "Est. API value");
  const valuation = (v?: UsageValue) => formatUsageValue(v, locale);
  const coverage = (v: UsageValue): [string, string][] =>
    v.unpriced
      ? [
          [
            t("未定价请求", "Unpriced requests"),
            v.unpriced.toLocaleString(locale),
          ],
        ]
      : [];
  const rangeValue = days.reduce(
    (sum, d) => ({
      usd: sum.usd + (d.value?.usd ?? 0),
      priced: sum.priced + (d.value?.priced ?? 0),
      unpriced: sum.unpriced + (d.value?.unpriced ?? 0),
    }),
    { usd: 0, priced: 0, unpriced: 0 },
  );
  const modelRows = (r: Ranked): [string, string][] => {
    const result: [string, string][] = [
      [t("请求次数", "Requests"), String(r.runs)],
      ["Tokens", r.tokens.toLocaleString(locale)],
      [priceLabel, valuation(r.value)],
      ...coverage(r.value),
    ];
    if (r.rates) {
      const unit = (n: number) => (n ? "$" + n + " / 1M" : "—");
      result.push(
        [t("普通输入", "Uncached input"), unit(r.rates.input)],
        [t("缓存读取", "Cache read"), unit(r.rates.read)],
        [t("缓存写入", "Cache write"), unit(r.rates.write)],
        [t("输出（含推理）", "Output incl. reasoning"), unit(r.rates.output)],
      );
    }
    return result;
  };
  const series = (
    [
      ["tokens", "Tokens"],
      ["runs", t("请求次数", "Requests")],
      ["durationMs", t("运行时长", "Run time")],
      ["inputTokens", t("输入 Token", "Input tokens")],
      ["outputTokens", t("输出 Token", "Output tokens")],
    ] as const
  ).map(([key, label]) => ({
    label,
    values: days.map((d) => d[key]),
    format: (n: number) =>
      key === "durationMs"
        ? n < 60000
          ? Math.round(n / 1000) + (zh ? " 秒" : "s")
          : time(n, zh)
        : key === "runs"
          ? n.toLocaleString(locale)
          : compact(n, locale),
    duration: key === "durationMs",
  }));
  const metrics = [
    ...series,
    {
      label:
        rangeValue.priced && rangeValue.unpriced
          ? t("API 估值 · 部分", "API est. · Partial")
          : priceLabel,
      values: days.map((day) => day.value?.usd ?? 0),
      format: (_: number, index?: number) =>
        index === undefined
          ? formatUsageValue(rangeValue, locale, "compact")
          : valuation(days[index]?.value),
    },
  ];
  const ranking:
    | (Ranked | { name: string; runs: number; tokens: number })[]
    | undefined =
    dimension === "tools"
      ? data?.tools.map((tool) => ({
          name: friendly(tool.tool),
          runs: tool.runs,
          tokens: 0,
        }))
      : dimension === "profiles"
        ? data?.profiles.map((row) => ({
            ...row,
            name: profileName(row.name, zh),
          }))
        : data?.models;
  const field = dimension === "tools" ? "runs" : "tokens";
  const sum = ranking?.reduce((v, r) => v + r[field], 0) ?? 0;
  const visibleModels =
    data?.models.slice(modelPage * 10, modelPage * 10 + 10) ?? [];
  const modelPages = Math.max(1, Math.ceil((data?.models.length ?? 0) / 10));
  const busiestDay =
    data && data.busiestWeekday >= 0
      ? new Intl.DateTimeFormat(locale, { weekday: "long" }).format(
          new Date(2026, 8, 20 + data.busiestWeekday),
        )
      : "—";
  return (
    <UiProvider
      density="compact"
      theme={snapshot?.theme?.mode ?? "system"}
      locale={zh ? "zh-CN" : "en"}
      className="usage-settings-ui yomni-settings-codex"
    >
      <SettingsPage
        width="wide"
        title={t("用量统计", "Usage statistics")}
        actions={
          <>
            <Button
              variant="outline"
              size="small"
              disabled={loading}
              aria-busy={loading || undefined}
              onClick={() => void refresh()}
            >
              <RefreshCw size={15} />
              {t("刷新", "Refresh")}
            </Button>
            <Tabs
              variant="quiet"
              value={String(range)}
              onValueChange={(value) =>
                setRange(Number(value) as 7 | 30 | 90 | 365)
              }
            >
              <TabsList aria-label={t("趋势日期范围", "Trend date range")}>
                {([7, 30, 90, 365] as const).map((value) => (
                  <TabsTrigger key={value} value={String(value)}>
                    {value === 365
                      ? t("全年", "Year")
                      : t(`${value} 天`, `${value} days`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </>
        }
      >
        {error && <DialogNotice tone="error">{error}</DialogNotice>}
        {loadError && <DialogNotice tone="error">{loadError}</DialogNotice>}
        {loading && !data && (
          <DialogNotice>{t("正在汇总…", "Loading…")}</DialogNotice>
        )}
        {data && (
          <>
            <SettingsTrend
              metrics={metrics}
              dates={days.map((day) =>
                new Date(day.date + "T12:00:00").toLocaleDateString(locale, {
                  month: "short",
                  day: "numeric",
                }),
              )}
              onInspect={(i) =>
                inspect({
                  name: days[i]!.date,
                  rows: [
                    ...series.map((m): [string, string] => [
                      m.label,
                      m.duration
                        ? m.format(m.values[i]!)
                        : m.values[i]!.toLocaleString(locale),
                    ]),
                    [priceLabel, valuation(days[i]!.value)],
                    ...coverage(days[i]!.value),
                  ],
                })
              }
            />
            <div className="atlas-ranking">
              <Tabs
                variant="underline"
                value={dimension}
                onValueChange={setDimension}
              >
                <TabsList aria-label={t("累计分布", "All-time distribution")}>
                  <TabsTrigger value="models">
                    {t("模型", "Models")}
                  </TabsTrigger>
                  <TabsTrigger value="profiles">
                    {t("配置", "Profiles")}
                  </TabsTrigger>
                  <TabsTrigger value="tools">{t("工具", "Tools")}</TabsTrigger>
                </TabsList>
              </Tabs>
              <small>{t("全部时间", "All time")}</small>
            </div>
            <div className="atlas-ranks">
              {ranking?.length ? (
                ranking.slice(0, 6).map((r, i) => (
                  <SettingsShare
                    key={dimension + i}
                    name={r.name}
                    value={compact(r[field], locale)}
                    ratio={sum ? r[field] / sum : 0}
                    icon={
                      dimension === "tools" ? (
                        <Wrench size={18} />
                      ) : (
                        <ModelBrandIcon model={r.name} size={20} />
                      )
                    }
                    onInspect={() =>
                      inspect({
                        name: r.name,
                        rows:
                          "value" in r
                            ? modelRows(r)
                            : [[t("调用", "Calls"), String(r.runs)]],
                      })
                    }
                  />
                ))
              ) : (
                <p>{t("暂无数据", "No data")}</p>
              )}
            </div>
            <Dialog
              open={!!selected}
              onOpenChange={(v) => {
                if (!v) inspect(null);
              }}
              title={selected?.name ?? ""}
            >
              <dl className="atlas-detail">
                {selected?.rows.map(([n, v]) => (
                  <div key={n}>
                    <dt>{n}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            </Dialog>
            <TokenActivity days={data.daily} endDate={days.at(-1)!.date} />
            <div className="usage-stats">
              <UsageStat
                label={t("累计 Token", "Total tokens")}
                value={compact(data.totalTokens, locale)}
              />
              <UsageStat
                label={t("输入 Token", "Input tokens")}
                value={compact(data.inputTokens, locale)}
              />
              <UsageStat
                label={t("输出 Token", "Output tokens")}
                value={compact(data.outputTokens, locale)}
              />
              <UsageStat
                label={t("缓存写入", "Cache write")}
                value={compact(data.cacheWriteTokens, locale)}
              />
              <UsageStat
                label={t("缓存读取", "Cache read")}
                value={compact(data.cacheReadTokens, locale)}
              />
              <UsageStat
                label={t("请求总数", "Total requests")}
                value={data.runs.toLocaleString(locale)}
              />
              <UsageStat
                label={t("缓存命中率", "Cache hit rate")}
                value={`${Math.round(data.cacheHitRate * 100)}%`}
              />
              <UsageStat
                label={t("峰值 Token", "Peak tokens")}
                value={compact(data.peakTokens, locale)}
              />
            </div>
            <div className="usage-details">
              <SettingsPanel title={t("活动洞察", "Activity insights")}>
                <dl>
                  <div>
                    <dt>{t("会话数", "Sessions")}</dt>
                    <dd>{data.sessions}</dd>
                  </div>
                  <div>
                    <dt>{t("平均每次 Token", "Average tokens")}</dt>
                    <dd>{compact(data.averageTokens, locale)}</dd>
                  </div>
                  <div>
                    <dt>{t("最长聊天时长", "Longest chat")}</dt>
                    <dd>{time(data.longestDurationMs, zh)}</dd>
                  </div>
                  <div>
                    <dt>{t("当前连续天数", "Current streak")}</dt>
                    <dd>{data.currentStreak}</dd>
                  </div>
                  <div>
                    <dt>{t("最长连续天数", "Longest streak")}</dt>
                    <dd>{data.longestStreak}</dd>
                  </div>
                  <div>
                    <dt>{t("最活跃时段", "Busiest hour")}</dt>
                    <dd>
                      {data.busiestHour < 0
                        ? "—"
                        : `${busiestDay} · ${String(data.busiestHour).padStart(2, "0")}:00`}
                    </dd>
                  </div>
                </dl>
              </SettingsPanel>
              <SettingsPanel
                title={t("最常用的插件与工具", "Most-used plugins & tools")}
              >
                <UsageRankList
                  data={data.tools.slice(0, 6).map((item) => ({
                    name: friendly(item.owner),
                    detail: friendly(item.tool),
                    value: `${item.runs}×`,
                  }))}
                />
              </SettingsPanel>
              <SettingsPanel
                title={t("API 配置分布", "API profile distribution")}
              >
                <BarChart
                  formatValue={(value) => compact(value, locale)}
                  data={data.profiles.slice(0, 6).map((item) => ({
                    label: profileName(item.name, zh),
                    value: item.tokens,
                  }))}
                  emptyLabel={t("暂无数据", "No data")}
                />
              </SettingsPanel>
              <SettingsPanel title={t("推理强度偏好", "Reasoning preference")}>
                <ColumnChart
                  data={data.efforts.map((item) => ({
                    label: effortName(item.name, zh),
                    value: item.runs,
                  }))}
                  emptyLabel={t("暂无数据", "No data")}
                />
              </SettingsPanel>
            </div>
            <SettingsPanel
              className="usage-models"
              title={t("模型用量", "Model usage")}
            >
              <div className="usage-table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>{t("模型", "Model")}</th>
                      <th>{t("请求", "Requests")}</th>
                      <th>{t("总量", "Total")}</th>
                      <th>{priceLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleModels.map((item) => (
                      <tr key={item.name}>
                        <td>{item.name}</td>
                        <td>{item.runs.toLocaleString(locale)}</td>
                        <td>{compact(item.tokens, locale)}</td>
                        <td>
                          <Button
                            variant="quiet"
                            size="small"
                            aria-label={priceLabel + " · " + item.name}
                            onClick={() =>
                              inspect({
                                name: item.name,
                                rows: modelRows(item),
                              })
                            }
                          >
                            {valuation(item.value)}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!data.models.length && <p>{t("暂无数据", "No data")}</p>}
              {modelPages > 1 && (
                <footer>
                  <Button
                    size="icon"
                    variant="quiet"
                    title={t("上一页", "Previous page")}
                    aria-label={t("上一页", "Previous page")}
                    disabled={modelPage === 0}
                    onClick={() => setModelPage((page) => page - 1)}
                  >
                    <ChevronLeft size={16} />
                  </Button>
                  <span>
                    {modelPage + 1} / {modelPages}
                  </span>
                  <Button
                    size="icon"
                    variant="quiet"
                    title={t("下一页", "Next page")}
                    aria-label={t("下一页", "Next page")}
                    disabled={modelPage + 1 >= modelPages}
                    onClick={() => setModelPage((page) => page + 1)}
                  >
                    <ChevronRight size={16} />
                  </Button>
                </footer>
              )}
            </SettingsPanel>
            <SettingsDisclosure title={t("统计口径", "Accounting details")}>
              <p className="usage-footnote">
                {t(
                  "按当前价表的标准美元单价重算历史用量，仅供比较。订阅用量不代表额外扣款。未计入分时优惠、长上下文加价或渠道差价。未定价请求只统计 Token。",
                  "API estimates use the current standard USD reference rates, including for past usage. Subscription value is not an extra charge. Time discounts, long-context premiums and reseller rates are excluded. Unpriced runs count toward tokens only.",
                )}{" "}
                {data.priceSource}
              </p>
              <p className="usage-footnote">
                {t(
                  "仅统计服务端返回的用量。输入已包含缓存，输出已包含推理。",
                  "Only provider-reported usage is counted. Input includes cache tokens and output includes reasoning.",
                )}
              </p>
            </SettingsDisclosure>
          </>
        )}
      </SettingsPage>
    </UiProvider>
  );
}
mountPlugin(<UsageSettings />);
