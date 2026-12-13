import type { PluginManifest } from "@yomni/contracts";
import { Search } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import { useTranslation } from "react-i18next";
import { extensionPoints } from "./ExtensionPoints";

const regions = {
  navigation: [4, 4, 35, 84],
  footer: [4, 91, 35, 15],
  header: [43, 4, 110, 15],
  body: [43, 22, 110, 48],
  composer: [43, 73, 110, 22],
  dock: [43, 98, 110, 8],
  panel: [157, 4, 39, 102],
} as const;

function region(id: string): keyof typeof regions | undefined {
  if (id.includes("settings")) return "navigation";
  if (id.endsWith(".panels")) return "panel";
  if (id.endsWith(".sidebar-footer")) return "footer";
  if (id.endsWith(".header")) return "header";
  if (id.endsWith(".dock")) return "dock";
  if (id.includes("composer")) return "composer";
  if (id !== "yomni.host.inject") return "body";
}

export function MarketLocations({
  manifest,
  onSearch,
}: {
  manifest: PluginManifest;
  onSearch(value: string, id: string): void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const points = extensionPoints(manifest).filter((point) => region(point.id));
  if (!points.length) return null;
  const active = new Set(points.map((point) => region(point.id)));
  return (
    <section className="market-locations">
      <h3>{zh ? "使用位置示意" : "Where it appears"}</h3>
      <div>
        <svg viewBox="0 0 200 110" aria-hidden="true">
          {Object.entries(regions).map(([id, [x, y, width, height]]) => (
            <rect
              key={id}
              rx="3"
              x={x}
              y={y}
              width={width}
              height={height}
              fill={
                active.has(id as keyof typeof regions)
                  ? "var(--yomni-accent)"
                  : "currentColor"
              }
            />
          ))}
        </svg>
        <div>
          {points.map(({ id, Icon, cn, en }) => {
            const name = zh ? cn : en;
            return (
              <Button
                key={id}
                size="small"
                variant="outline"
                aria-label={
                  zh
                    ? "查找同样位于" + name + "的插件"
                    : "Find plugins in " + name
                }
                onClick={() => onSearch(name, id)}
              >
                <Icon size={14} />
                {name}
                <Search size={12} />
              </Button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
