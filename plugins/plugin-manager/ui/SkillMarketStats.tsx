import type { SkillMarketEntry } from "@yomni/contracts/skills";
import { Download, Star } from "@yomni/ui/icons";
import { Tooltip } from "@yomni/ui/tooltip";

/** Each count keeps its upstream meaning; unavailable statistics stay absent. */
export function SkillMarketStats({
  entry,
  language,
  detailed = false,
}: {
  entry: SkillMarketEntry;
  language: string;
  detailed?: boolean;
}) {
  const zh = language.startsWith("zh");
  const metrics = [
    {
      key: "stars",
      value: entry.stars,
      label: zh ? "收藏" : "Stars",
      icon: Star,
    },
    {
      key: "downloads",
      value: entry.downloads,
      label: zh ? "下载" : "Downloads",
      icon: Download,
    },
    {
      key: "installs",
      value: entry.installs,
      label: zh ? "安装" : "Installs",
      icon: Download,
    },
  ].filter(
    (metric) =>
      metric.value !== undefined &&
      (detailed || metric.key !== "installs" || entry.downloads === undefined),
  );
  if (!metrics.length) return detailed ? null : <>{entry.repository}</>;
  const format = new Intl.NumberFormat(
    zh ? "zh-CN" : "en",
    detailed ? {} : { notation: "compact", maximumFractionDigits: 1 },
  );
  const full = new Intl.NumberFormat(zh ? "zh-CN" : "en");
  return (
    <span
      className={`skill-market-stats${detailed ? " skill-market-stats-detailed" : ""}`}
    >
      {metrics.map(({ key, value, label, icon: Icon }) => (
        <Tooltip key={key} content={`${label}: ${full.format(value!)}`}>
          <span
            className="skill-market-stat"
            aria-label={`${label}: ${full.format(value!)}`}
          >
            <Icon size={13} />
            <span>{format.format(value!)}</span>
            {detailed && <span>{label}</span>}
          </span>
        </Tooltip>
      ))}
    </span>
  );
}
