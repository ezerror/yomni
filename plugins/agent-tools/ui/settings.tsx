import { useTranslation } from "react-i18next";
import type { ApprovalMode } from "@anypal/contracts";
import { Select } from "@anypal/ui/primitives";
import {
  SettingsPage,
  SettingsPanel,
  Form,
  FormItem,
} from "@anypal/ui/settings";
import { useApprovalMode } from "./useApprovalMode";
import { ToolApprovalSettings } from "./ToolApprovalSettings";
import { FullAccessConfirmation } from "./FullAccessConfirmation";
export default function ApprovalSettings() {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const approval = useApprovalMode();
  if (!approval.ready && !approval.error) return null;
  return (
    <SettingsPage title={zh ? "操作确认" : "Action approvals"}>
      <SettingsPanel title={zh ? "操作确认" : "Action approvals"}>
        <Form>
          <FormItem variant="inline" label={zh ? "批准模式" : "Approval mode"}>
            <Select
              label={zh ? "批准模式" : "Approval mode"}
              width="compact"
              value={approval.mode}
              disabled={approval.busy}
              options={[
                { value: "ask", label: zh ? "请求批准" : "Ask approval" },
                { value: "smart", label: zh ? "帮我批准" : "Approve low-risk" },
                { value: "full", label: zh ? "完全访问权限" : "Full access" },
              ]}
              onValueChange={(value) =>
                void approval.update(value as ApprovalMode)
              }
            />
          </FormItem>
        </Form>
        {approval.error && <p role="alert">{approval.error}</p>}
        <ToolApprovalSettings />
        <FullAccessConfirmation
          open={approval.confirmFull}
          busy={approval.busy}
          error={approval.error}
          onCancel={approval.cancelFull}
          onConfirm={() => void approval.approveFull()}
        />
      </SettingsPanel>
    </SettingsPage>
  );
}
