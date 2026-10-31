import { useEffect, useRef, useState } from "react";
import { Button } from "@anypal/ui/primitives";
import { Form, FormItem, SettingsPanel } from "@anypal/ui/settings";
import type { ProviderDelegationGrant } from "@anypal/contracts";
import { usePluginUi } from "../plugin-ui/PluginUiProvider";

export function ProviderApprovalSettings({
  zh,
}: {
  zh: boolean;
}): React.JSX.Element {
  const { projectId, sessionId } = usePluginUi();
  const [items, setItems] = useState<readonly ProviderDelegationGrant[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    let sequence = 0;
    setBusy(false);
    setItems([]);
    const refresh = async () => {
      const request = ++sequence;
      try {
        const value = await window.pal.plugins.providerApprovals(
          projectId,
          sessionId || undefined,
        );
        if (current === generation.current && request === sequence) {
          setItems(value);
          setError("");
        }
      } catch {
        if (current === generation.current)
          setError(
            zh ? "无法加载委托授权" : "Could not load delegation approvals",
          );
      }
    };
    void refresh();
    const stop = window.pal.plugins.onUiChanged(() => void refresh());
    return () => {
      ++generation.current;
      stop();
    };
  }, [projectId, sessionId, zh, revision]);
  return (
    <SettingsPanel
      title={zh ? "已允许的提供者委托" : "Allowed provider delegations"}
    >
      <p className="settings-description">
        {zh
          ? "当前项目中选择“始终允许”的授权。撤销后，下次调用重新询问。"
          : "Always-allow approvals for this project. Revoking asks again next time."}
      </p>
      <Form>
        {items.map((item) => (
          <FormItem
            key={item.id}
            variant="inline"
            label={item.capability}
            description={`${item.source} → ${item.provider}`}
          >
            <Button
              data-tone="danger"
              disabled={busy}
              onClick={() => {
                const current = generation.current;
                setBusy(true);
                void window.pal.plugins
                  .revokeProviderApproval({
                    id: item.id,
                    projectId,
                    ...(sessionId ? { sessionId } : {}),
                  })
                  .then(() => {
                    if (current === generation.current)
                      setRevision((value) => value + 1);
                  })
                  .catch(() => {
                    if (current === generation.current)
                      setError(
                        zh ? "无法撤销授权" : "Could not revoke approval",
                      );
                  })
                  .finally(() => {
                    if (current === generation.current) setBusy(false);
                  });
              }}
            >
              {zh ? "撤销" : "Revoke"}
            </Button>
          </FormItem>
        ))}
      </Form>
      {!items.length && (
        <p className="settings-description">
          {zh ? "没有记住的委托授权" : "No remembered delegation approvals"}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </SettingsPanel>
  );
}
