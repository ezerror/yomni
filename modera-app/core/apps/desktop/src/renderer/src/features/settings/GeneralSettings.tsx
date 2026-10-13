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
import { Select } from "@modera/ui";
import {
  Form,
  FormItem,
  SettingsColumns,
  SettingsPage,
  SettingsPanel,
} from "@modera/ui/settings";

export function GeneralSettings(): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const approval = useApprovalMode();
  const settingsPresentation = useSettingsPresentation();
  const zh = i18n.language.startsWith("zh");
  const languages = [
    { value: "zh-CN", label: "简体中文" },
    { value: "en", label: "English" },
  ];
  return (
    <SettingsPage
      title={t("settings.general")}
      description={t("settings.generalDescription")}
    >
      <SettingsColumns columns={2}>
        <SettingsPanel
          title={
            i18n.language.startsWith("zh")
              ? "界面与语言"
              : "Interface and language"
          }
          description={
            i18n.language.startsWith("zh")
              ? "适用于所有工作区。"
              : "Applies to every workspace."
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
                value={i18n.language.startsWith("en") ? "en" : "zh-CN"}
                options={languages}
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
          description={
            i18n.language.startsWith("zh")
              ? "选择何时询问，并管理已记住的授权。"
              : "Choose when to ask and manage remembered approvals."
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
                    value as import("@modera/contracts").ApprovalMode,
                  )
                }
              />
            </FormItem>
          </Form>
          <p className="settings-description">
            {approval.mode === "ask"
              ? zh
                ? "编辑文件和访问网络等操作会请求批准。"
                : "File changes and network access require approval."
              : approval.mode === "smart"
                ? zh
                  ? "只自动批准已识别的低风险读取；不确定的操作仍会询问。"
                  : "Only recognized low-risk reads are automatic; uncertain actions still ask."
                : zh
                  ? "不再逐次询问。外部 Codex 新任务也可访问工作区外文件。请仅在信任当前任务时使用。"
                  : "No per-action prompts. New external Codex runs can access files outside the workspace. Use only for trusted tasks."}
          </p>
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
