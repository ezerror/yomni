import type {
  AgentConnectionInput,
  ConnectionAdapterDescriptor,
} from "@modera/contracts";
import { useTranslation } from "react-i18next";
import { SettingsSelect } from "../SettingsSelect";
import { ModelBrandIcon } from "../../../components/ModelBrandIcon";
import { CliDiscovery } from "./CliDiscovery";
export function ConnectionFields({
  form,
  setForm,
  adapters,
  onIdentityChange,
}: {
  form: AgentConnectionInput;
  setForm(value: AgentConnectionInput): void;
  adapters: readonly ConnectionAdapterDescriptor[];
  onIdentityChange(): void;
}) {
  const { t } = useTranslation("core");
  const descriptor = adapters.find((a) => a.id === form.adapterId);
  return (
    <div className="service-connection-row">
      <label>
        {t("connections.cliType")}
        <SettingsSelect
          ariaLabel={t("connections.cliType")}
          width="fill"
          disabled={Boolean(form.id)}
          value={form.adapterId}
          options={adapters.map((a) => ({
            value: a.id,
            label: a.name,
            icon: <ModelBrandIcon model={a.providerId} size={16} />,
          }))}
          onChange={(id) => {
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
      </label>
      <label>
        {t("settings.profileName")}
        <input
          required
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
      </label>
      <label>
        {t("connections.executable")}
        <input
          required
          value={form.executable}
          onChange={(e) => {
            setForm({ ...form, executable: e.target.value });
            onIdentityChange();
          }}
        />
      </label>
      {form.adapterId === "custom-acp" && (
        <label className="cli-launch-args">
          {t("connections.launchArgs")}
          <textarea
            disabled={Boolean(form.id)}
            value={(form.launchArgs ?? []).join("\n")}
            rows={3}
            onChange={(event) =>
              setForm({ ...form, launchArgs: event.target.value.split("\n") })
            }
          />
        </label>
      )}
      <label>
        {t("connections.authentication")}
        <SettingsSelect
          width="fill"
          disabled={Boolean(form.id)}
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
          onChange={(v) =>
            setForm({
              ...form,
              authentication: v as AgentConnectionInput["authentication"],
            })
          }
        />
      </label>
      <label className="service-check">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
        />
        {t("api.enabled")}
      </label>
      {form.adapterId !== "custom-acp" && (
        <CliDiscovery
          adapterId={form.adapterId}
          onFound={(executable) => {
            setForm({ ...form, executable });
            onIdentityChange();
          }}
        />
      )}
    </div>
  );
}
