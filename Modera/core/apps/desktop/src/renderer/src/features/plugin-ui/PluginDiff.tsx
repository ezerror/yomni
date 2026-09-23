import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { lineDiff } from "./lineDiff";
import type { PluginUiNode } from "@modera/contracts";
export function PluginDiff({
  node,
}: {
  node: Extract<PluginUiNode, { type: "diff" }>;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const diff = useMemo(
    () => lineDiff(node.before, node.after, node.startLine),
    [node.before, node.after, node.startLine],
  );
  return (
    <div className="plugin-diff">
      <div className="plugin-diff-stats">
        <span>+{diff.added}</span> <span>−{diff.removed}</span>
        {(node.truncated || diff.truncated) && (
          <small>{t("pluginUi.excerpt")}</small>
        )}
        {diff.newlineChanged && <small>{t("pluginUi.newline")}</small>}
      </div>
      <div
        className="plugin-diff-lines"
        role="table"
        aria-label={t("pluginUi.diff")}
      >
        {diff.rows.map((row, index) => (
          <div className="plugin-diff-row" role="row" key={index}>
            {(["left", "right"] as const).map((side) => (
              <div
                key={side}
                role="cell"
                className={`plugin-diff-cell ${row[side]?.changed ? (side === "left" ? "removed" : "added") : ""}`}
              >
                <span>{row[side]?.line}</span>
                <code>
                  {row[side]
                    ? `${row[side]!.changed ? (side === "left" ? "− " : "+ ") : "  "}${row[side]!.text}`
                    : ""}
                </code>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
