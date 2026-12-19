import { useTranslation } from "react-i18next";
import { useState } from "react";
import { usePagePreparation } from "@yomni/ui-runtime";
import type { ApprovalMode, RememberedToolApproval } from "@yomni/contracts";
import { Select } from "@yomni/ui/primitives";
import { SettingsPanel, Form, FormItem } from "@yomni/ui/settings";
import { useApprovalMode } from "./useApprovalMode";
import { ToolApprovalSettings } from "./ToolApprovalSettings";
import { FullAccessConfirmation } from "./FullAccessConfirmation";
export default function ApprovalSettings() {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [grants, setGrants] = useState<readonly RememberedToolApproval[]>([]);
  const approval = useApprovalMode(setGrants);
  const loading = !approval.ready && !approval.error;
  usePagePreparation(loading);
  if (loading) return null;
  return (
    <SettingsPanel title={zh ? "操作确认" : "Action approvals"}>
      <Form>
        <FormItem
          variant="inline"
          label={zh ? "默认批准模式" : "Default approval mode"}
        >
          <Select
            label={zh ? "默认批准模式" : "Default approval mode"}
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
      <ToolApprovalSettings
        grants={grants}
        onRevoked={(id) =>
          setGrants((items) => items.filter((item) => item.id !== id))
        }
      />
      <FullAccessConfirmation
        open={approval.confirmFull}
        busy={approval.busy}
        error={approval.error}
        onCancel={approval.cancelFull}
        onConfirm={() => void approval.approveFull()}
      />
    </SettingsPanel>
  );
}
