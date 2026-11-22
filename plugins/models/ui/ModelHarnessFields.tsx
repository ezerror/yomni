import { useTranslation } from "react-i18next";
import type {
  AgentHarnessOption,
  ModelConfiguration,
  ModelProtocol,
} from "@yomni/contracts/model-profiles";
import { Button, Input, Switch } from "@yomni/ui/primitives";
import { Form, FormItem } from "@yomni/ui/settings";

const protocols = {
  "openai-chat": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
} as const;

export function ModelHarnessFields({
  model,
  protocol,
  baseUrl,
  harnesses,
  value,
  onChange,
  busy,
  onTest,
}: {
  model: string;
  protocol: ModelProtocol;
  baseUrl: string;
  harnesses: readonly AgentHarnessOption[];
  value: ModelConfiguration;
  onChange(value: ModelConfiguration): void;
  busy: boolean;
  onTest(harness: AgentHarnessOption): void;
}) {
  const { t } = useTranslation("core");
  const endpoints = value.protocolEndpoints ?? {};
  const disabled = value.disabledCompatibilityHarnesses ?? [];
  return (
    <details className="model-supported-levels model-harness-settings">
      <summary>{t("models.harnessProtocols")}</summary>
      <Form columns={1}>
        {harnesses.map((item) => {
          const compatibility =
            item.protocol &&
            item.protocol !== protocol &&
            !endpoints[item.protocol];
          const enabled = !compatibility || !disabled.includes(item.id);
          const label = t(
            compatibility ? "models.harnessCompatible" : "models.harnessDirect",
            { harness: item.name },
          );
          return (
            <FormItem
              key={item.id}
              label={label}
              variant="inline"
              controlWidth="short"
            >
              <Button
                type="button"
                size="small"
                variant="quiet"
                disabled={!enabled || busy}
                aria-label={t("models.testHarnessTools", {
                  harness: item.name,
                })}
                onClick={() => onTest(item)}
              >
                {t("models.testTools")}
              </Button>
              {compatibility && (
                <Switch
                  label={label}
                  checked={enabled}
                  disabled={busy}
                  onCheckedChange={(checked) =>
                    onChange({
                      ...value,
                      disabledCompatibilityHarnesses: checked
                        ? disabled.filter((id) => id !== item.id)
                        : [...new Set([...disabled, item.id])],
                    })
                  }
                />
              )}
            </FormItem>
          );
        })}
        {(Object.keys(protocols) as ModelProtocol[])
          .filter((other) => other !== protocol)
          .map((other) => {
            const endpoint = endpoints[other];
            const label = protocols[other];
            return (
              <FormItem
                key={other}
                label={label}
                labelTone="muted"
                variant={endpoint ? "stacked" : "inline"}
              >
                {endpoint ? (
                  <>
                    <Input
                      type="url"
                      label={t("models.harnessEndpoint", { protocol: label })}
                      value={endpoint.baseUrl}
                      onChange={(url) =>
                        onChange({
                          ...value,
                          protocolEndpoints: {
                            ...endpoints,
                            [other]: { ...endpoint, baseUrl: url },
                          },
                        })
                      }
                    />
                    <Input
                      label={t("models.harnessUpstreamId")}
                      placeholder={model}
                      value={endpoint.model ?? ""}
                      onChange={(id) =>
                        onChange({
                          ...value,
                          protocolEndpoints: {
                            ...endpoints,
                            [other]: {
                              baseUrl: endpoint.baseUrl,
                              ...(id ? { model: id } : {}),
                            },
                          },
                        })
                      }
                    />
                    <Button
                      type="button"
                      size="small"
                      variant="quiet"
                      onClick={() => {
                        const next = { ...endpoints };
                        delete next[other];
                        onChange({ ...value, protocolEndpoints: next });
                      }}
                    >
                      {t("models.removeEndpoint")}
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    size="small"
                    variant="outline"
                    onClick={() =>
                      onChange({
                        ...value,
                        protocolEndpoints: {
                          ...endpoints,
                          [other]: { baseUrl },
                        },
                      })
                    }
                  >
                    {t("models.addDirectEndpoint")}
                  </Button>
                )}
              </FormItem>
            );
          })}
      </Form>
    </details>
  );
}
