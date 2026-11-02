import { LANGUAGE_OPTIONS } from "../../i18n";
import { resolveLocale } from "@anypal/contracts";
import { DefaultProviderSettings } from "./DefaultProviderSettings";
import { preferenceKey } from "../../app/preference-storage";
import {
  saveSettingsPresentation,
  useSettingsPresentation,
  type SettingsPresentation,
} from "../../app/settings-presentation";
import { ToolApprovalSettings } from "./ToolApprovalSettings";
import { useApprovalMode } from "./useApprovalMode";
import { FullAccessConfirmation } from "./FullAccessConfirmation";
import { NetworkSettings } from "./NetworkSettings";
import { useTranslation } from "react-i18next";
import { Select } from "@anypal/ui/primitives";
import {
  Form,
  FormItem,
  SettingsColumns,
  SettingsPage,
  SettingsPanel,
} from "@anypal/ui/settings";

export function GeneralSettings(): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const approval = useApprovalMode();
  const settingsPresentation = useSettingsPresentation();
  const zh = i18n.language.startsWith("zh");
  return (
    <SettingsPage
      title={t("settings.general")}
      description={
        zh
          ? "管理界面、默认提供者与操作偏好。选项修改后自动保存，网络代理需单独保存。"
          : "Manage interface, provider and action preferences. Options save automatically; save network proxy changes separately."
      }
    >
      <SettingsColumns columns={2}>
        <DefaultProviderSettings zh={zh} />
        <SettingsPanel
          title={
            i18n.language.startsWith("zh")
              ? "界面与语言"
              : "Interface and language"
          }
        >
          <Form>
            <FormItem
              variant="inline"
              label={zh ? "设置打开方式" : "Open settings as"}
              description={
                zh
                  ? "下次打开设置时生效。弹窗关闭后返回原工作区。"
                  : "Applies the next time you open settings. Closing the dialog returns to your workspace."
              }
            >
              <Select
                label={zh ? "设置打开方式" : "Open settings as"}
                width="compact"
                value={settingsPresentation}
                options={[
                  { value: "page", label: zh ? "页面" : "Page" },
                  { value: "modal", label: zh ? "弹窗" : "Dialog" },
                ]}
                onValueChange={(value) =>
                  saveSettingsPresentation(value as SettingsPresentation)
                }
              />
            </FormItem>
            <FormItem
              variant="inline"
              label={t("settings.language")}
              description={
                i18n.language.startsWith("zh")
                  ? "菜单、按钮和提示信息使用的语言"
                  : "Language used by menus, controls, and messages."
              }
            >
              <Select
                label={t("settings.language")}
                width="compact"
                value={resolveLocale(
                  i18n.language,
                  LANGUAGE_OPTIONS.map((item) => item.value),
                )}
                options={LANGUAGE_OPTIONS}
                onValueChange={(value) => {
                  localStorage.setItem(preferenceKey("locale"), value);
                  void i18n.changeLanguage(value);
                }}
              />
            </FormItem>
          </Form>
        </SettingsPanel>
        <SettingsPanel
          title={
            i18n.language.startsWith("zh") ? "操作确认" : "Action approvals"
          }
        >
          <Form>
            <FormItem
              variant="inline"
              label={zh ? "批准模式" : "Approval mode"}
              description={
                zh
                  ? "适用于所有对话；切换后，新操作按此模式执行。"
                  : "Applies to all conversations; new actions use this mode."
              }
            >
              <Select
                label={zh ? "批准模式" : "Approval mode"}
                width="compact"
                value={approval.mode}
                disabled={approval.busy}
                options={[
                  { value: "ask", label: zh ? "请求批准" : "Ask approval" },
                  {
                    value: "smart",
                    label: zh ? "帮我批准" : "Approve low-risk",
                  },
                  { value: "full", label: zh ? "完全访问权限" : "Full access" },
                ]}
                onValueChange={(value) =>
                  void approval.update(
                    value as import("@anypal/contracts").ApprovalMode,
                  )
                }
              />
            </FormItem>
          </Form>
          {approval.error && (
            <p role="alert" className="settings-description">
              {approval.error}
            </p>
          )}
          <ToolApprovalSettings />
        </SettingsPanel>
      </SettingsColumns>
      <NetworkSettings />
      <FullAccessConfirmation
        open={approval.confirmFull}
        busy={approval.busy}
        error={approval.error}
        onCancel={approval.cancelFull}
        onConfirm={() => void approval.approveFull()}
      />
    </SettingsPage>
  );
}
