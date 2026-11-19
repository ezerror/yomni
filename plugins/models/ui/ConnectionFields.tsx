import type {
  AgentConnectionInput,
  ConnectionAdapterDescriptor,
} from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { Input, Select, Switch, Textarea } from "@yomni/ui/primitives";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { Form, FormItem } from "@yomni/ui/settings";
import { DialogInset } from "@yomni/ui/dialog";
import { CliDiscovery } from "./CliDiscovery";
export function ConnectionFields({
  advanced,
  form,
  setForm,
  adapters,
  onIdentityChange,
}: {
  advanced: boolean;
  form: AgentConnectionInput;
  setForm(value: AgentConnectionInput): void;
  adapters: readonly ConnectionAdapterDescriptor[];
  onIdentityChange(): void;
}) {
  const { t } = useTranslation("core");
  const descriptor = adapters.find((a) => a.id === form.adapterId);
  return (
    <>
      {!form.id && (
        <Form columns={2}>
          <FormItem label={t("connections.cliType")} labelTone="muted">
            <Select
              label={t("connections.cliType")}
              value={form.adapterId}
              options={adapters.map((a) => ({
                value: a.id,
                label: a.name,
                icon: <ModelBrandIcon model={a.providerId} size={16} />,
              }))}
              onValueChange={(id) => {
                const next = adapters.find((a) => a.id === id);
                if (!next) return;
                setForm({
                  ...form,
                  adapterId: id,
                  name: next.name,
                  executable: next.executable,
                  launchArgs: [],
                  authentication: "cli",
                  models: [],
                  availableModels: [],
                });
                onIdentityChange();
              }}
            />
          </FormItem>
          <FormItem label={t("connections.authentication")} labelTone="muted">
            <Select
              label={t("connections.authentication")}
              value={form.authentication}
              options={[
                { value: "cli", label: t("connections.cliAuth") },
                ...(descriptor?.capabilities.isolatedLogin
                  ? [
                      {
                        value: "isolated-cli",
                        label: t("connections.managedAuth"),
                      },
                    ]
                  : []),
              ]}
              onValueChange={(v) =>
                setForm({
                  ...form,
                  authentication: v as AgentConnectionInput["authentication"],
                })
              }
            />
          </FormItem>
        </Form>
      )}
      {(advanced || (!form.id && form.adapterId === "custom-acp")) && (
        <DialogInset>
          <Form columns={2}>
            <Input
              label={t("settings.profileName")}
              required
              value={form.name}
              onChange={(name) => setForm({ ...form, name })}
            />
            <Input
              label={t("connections.executable")}
              required
              value={form.executable}
              onChange={(executable) => {
                setForm({ ...form, executable });
                onIdentityChange();
              }}
            />
            {form.adapterId === "custom-acp" && (
              <Textarea
                className="cli-launch-args"
                label={t("connections.launchArgs")}
                disabled={Boolean(form.id)}
                value={(form.launchArgs ?? []).join("\n")}
                rows={3}
                onChange={(event) =>
                  setForm({
                    ...form,
                    launchArgs: event.target.value.split("\n"),
                  })
                }
              />
            )}
            <div className="service-check">
              <Switch
                label={t("api.enabled")}
                showLabel
                checked={form.enabled}
                onCheckedChange={(enabled) => setForm({ ...form, enabled })}
              />
            </div>
            {form.adapterId !== "custom-acp" && (
              <CliDiscovery
                adapterId={form.adapterId}
                onFound={(executable) => {
                  setForm({ ...form, executable });
                  if (executable !== form.executable) onIdentityChange();
                }}
              />
            )}
          </Form>
        </DialogInset>
      )}
    </>
  );
}
