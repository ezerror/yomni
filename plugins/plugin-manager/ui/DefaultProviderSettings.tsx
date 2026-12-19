import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { scopedPlugins } from "@yomni/plugin-sdk/application-clients";
import { observePluginChanges } from "@yomni/plugin-sdk/application-clients";
import { ProviderApprovalSettings } from "./ProviderApprovalSettings";
import { useLayoutEffect, useState, useRef } from "react";
import { Select } from "@yomni/ui/primitives";
import { Form, FormItem, SettingsPanel } from "@yomni/ui/settings";
import { usePagePreparation, usePluginUi } from "@yomni/ui-runtime";
import { localizeMetadata } from "@yomni/contracts";
import { useTranslation } from "react-i18next";

type Snapshot = Awaited<
  ReturnType<
    import("@yomni/plugin-sdk/plugin-catalog").PluginCatalogClient["defaultProviders"]
  >
>;
export function DefaultProviderSettings({
  zh,
}: {
  zh: boolean;
}): React.JSX.Element {
  const { i18n } = useTranslation();
  const platform = useApplicationPlatform();
  const { projectId, sessionId } = usePluginUi({ select: "scope" });
  const [items, setItems] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  usePagePreparation(items === undefined && !error);
  useLayoutEffect(() => {
    ++generation.current;
    setBusy(false);
    setItems(undefined);
    setError("");
    let alive = true;
    let sequence = 0;
    const refresh = async () => {
      const current = ++sequence;
      try {
        const value = await scopedPlugins(
          projectId,
          sessionId || undefined,
          platform,
        ).defaultProviders();
        if (alive && current === sequence) {
          setItems(value);
          setError("");
        }
      } catch {
        if (alive && current === sequence)
          setError(
            zh ? "无法加载默认提供者" : "Could not load default providers",
          );
      }
    };
    void refresh();
    const stop = observePluginChanges(() => void refresh(), platform);
    return () => {
      alive = false;
      ++generation.current;
      stop();
    };
  }, [platform, projectId, sessionId, zh]);
  const localizedItems = (items ?? []).map((item) =>
    localizeMetadata(item, i18n.language),
  );
  return (
    <>
      <SettingsPanel
        title={zh ? "默认提供者" : "Default providers"}
        help={
          zh
            ? "账户默认，修改后用于后续调用。未设置时，有多个提供者则询问。"
            : "Account defaults apply to future calls. If not set, ask when multiple providers are available."
        }
      >
        <Form>
          {localizedItems.map((item) => {
            const missing =
              item.selected &&
              !item.providers.some((provider) => provider.id === item.selected);
            return (
              <FormItem
                key={`${item.id}@${item.version}`}
                variant="inline"
                label={item.title}
              >
                <Select
                  label={item.title}
                  width="compact"
                  value={item.selected ?? "__ask__"}
                  disabled={busy}
                  options={[
                    {
                      value: "__ask__",
                      label: zh
                        ? "未设置（多个时询问）"
                        : "Not set (ask when multiple)",
                    },
                    ...(missing
                      ? [
                          {
                            value: item.selected!,
                            label: zh
                              ? "默认提供者不可用"
                              : "Default provider unavailable",
                            disabled: true,
                          },
                        ]
                      : []),
                    ...item.providers.map((provider) => ({
                      value: provider.id,
                      label: provider.title,
                    })),
                  ]}
                  onValueChange={(value) => {
                    const selectedGeneration = generation.current;
                    setBusy(true);
                    void scopedPlugins(
                      projectId,
                      sessionId || undefined,
                      platform,
                    )
                      .setDefaultProvider({
                        capability: item.id,
                        version: item.version,
                      })
                      .then(() =>
                        scopedPlugins(
                          projectId,
                          sessionId || undefined,
                          platform,
                        ).defaultProviders(),
                      )
                      .then((value) => {
                        if (generation.current === selectedGeneration)
                          setItems(value);
                      })
                      .catch(() => {
                        if (generation.current === selectedGeneration)
                          setError(
                            zh
                              ? "无法更新默认提供者"
                              : "Could not update default provider",
                          );
                      })
                      .finally(() => {
                        if (generation.current === selectedGeneration)
                          setBusy(false);
                      });
                  }}
                />
              </FormItem>
            );
          })}
        </Form>
        {items?.length === 0 && (
          <p className="settings-description">
            {zh ? "没有已注册的能力" : "No capabilities registered"}
          </p>
        )}
        {localizedItems
          .filter((item) => !item.providers.length)
          .map((item) => (
            <p
              key={`${item.id}@${item.version}`}
              className="settings-description"
            >
              {item.title}: {zh ? "没有可用提供者" : "No provider available"}
            </p>
          ))}
        {error && <p role="alert">{error}</p>}
      </SettingsPanel>
      <ProviderApprovalSettings zh={zh} />
    </>
  );
}
