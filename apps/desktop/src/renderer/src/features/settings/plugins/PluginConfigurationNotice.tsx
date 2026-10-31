import { useTranslation } from "react-i18next";
import { DialogNotice } from "@anypal/ui/dialog";
import type { DesktopApi } from "@anypal/contracts";

type Diagnostics = Awaited<
  ReturnType<DesktopApi["plugins"]["list"]>
>["configurationDiagnostics"];

export function PluginConfigurationNotice({
  diagnostics,
}: {
  diagnostics: Diagnostics;
}): React.JSX.Element | null {
  const { t } = useTranslation("core");
  if (!diagnostics?.length) return null;
  return (
    <DialogNotice>
      <strong>
        {t("plugins.configurationNotice", {
          defaultValue: "插件配置需要检查",
        })}
      </strong>
      <p>
        {t("plugins.configurationNoticeHint", {
          defaultValue: "部分配置无法读取或未生效，请按详情检查对应配置。",
        })}
      </p>
      <details>
        <summary>
          {t("plugins.errorDetails", { defaultValue: "技术详情" })}
        </summary>
        <ul>
          {diagnostics.map((item, index) => (
            <li key={`${item.level}:${item.severity}:${index}`}>
              <code>
                {item.level}: {item.message}
              </code>
            </li>
          ))}
        </ul>
      </details>
    </DialogNotice>
  );
}
