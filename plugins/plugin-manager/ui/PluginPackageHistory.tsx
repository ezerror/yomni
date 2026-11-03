import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginPackageRecord, PluginStatus } from "@anypal/contracts";
import { Button } from "@anypal/ui/primitives";
import { DialogNotice } from "@anypal/ui/dialog";
import { usePluginActions } from "./plugin-api";

export function PluginPackageHistory({
  item,
  busy,
  onRestore,
}: {
  item: PluginStatus;
  busy: boolean;
  onRestore: (digest: string) => void;
}) {
  const { pluginMarketApi } = usePluginActions();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [versions, setVersions] = useState<PluginPackageRecord[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    void pluginMarketApi
      .versions(item.manifest.id)
      .then((value) => {
        if (alive) setVersions(value);
      })
      .catch((cause) => {
        if (alive) setError(String(cause));
      });
    return () => {
      alive = false;
    };
  }, [item.manifest.id, item.package?.digest]);
  return (
    <section>
      <h2>{zh ? "独立安装包" : "Installed package"}</h2>
      <p>
        {zh
          ? "卸载保留配置与数据。更新或恢复版本前，请先在所有项目中停用插件。代码回退不会还原业务数据。"
          : "Uninstall retains settings and data. Disable in all scopes before updating or restoring. Code rollback does not restore data."}
      </p>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
      {versions.map((record) => (
        <div className="market-version" key={record.digest}>
          <span>
            v{record.version} ·{" "}
            {new Date(record.installedAt).toLocaleDateString()}
          </span>
          <Button
            variant="outline"
            disabled={
              busy ||
              item.state === "active" ||
              item.package?.digest === record.digest
            }
            onClick={() => onRestore(record.digest)}
          >
            {item.package?.digest === record.digest
              ? zh
                ? "当前版本"
                : "Current"
              : zh
                ? "恢复此版本"
                : "Restore"}
          </Button>
        </div>
      ))}
    </section>
  );
}
