import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { MODEL_PROVIDER_PRESETS } from "@modera/model-catalog";
import type { ModelProtocol } from "@modera/contracts";
import { ModelBrandIcon } from "../../../components/ModelBrandIcon";
import { SettingsSelect } from "../SettingsSelect";
import { ServiceHeadersEditor } from "./ServiceHeadersEditor";
import type { useServiceProfileForm } from "./useServiceProfileForm";

export function ServiceProfileFields({
  editor,
  advanced,
}: {
  editor: ReturnType<typeof useServiceProfileForm>;
  advanced: boolean;
}) {
  const { t } = useTranslation("core");
  const { form, update } = editor;
  const [showKey, setShowKey] = useState(false);
  return (
    <>
      <div className="service-connection-row">
        <label>
          {t("models.service")}
          <SettingsSelect
            width="fill"
            value={form.providerId}
            options={MODEL_PROVIDER_PRESETS.map((p) => ({
              value: p.id,
              label: p.name,
              icon: <ModelBrandIcon model={`${p.id} ${p.name}`} size={18} />,
            }))}
            onChange={editor.applyPreset}
          />
          <small className="service-endpoint">
            {form.baseUrl || t("models.setEndpoint")}
          </small>
        </label>
        <label>
          {t("settings.apiKey")}
          <span className="service-secret">
            <input
              type={showKey ? "text" : "password"}
              value={form.apiKey}
              autoComplete="off"
              placeholder={t("settings.apiKeyHint")}
              onChange={(e) => update("apiKey", e.target.value)}
            />
            <button
              type="button"
              aria-label={t(showKey ? "settings.hideKey" : "settings.showKey")}
              onClick={() => setShowKey(!showKey)}
            >
              {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </span>
        </label>
      </div>
      {(advanced || form.providerId === "custom") && (
        <section className="service-advanced" aria-label={t("models.advanced")}>
          <label>
            {t("settings.profileName")}
            <input
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
            />
          </label>
          <label>
            {t("settings.baseUrl")}
            <input
              type="url"
              value={form.baseUrl}
              placeholder="https://api.example.com/v1"
              onChange={(e) => update("baseUrl", e.target.value)}
            />
          </label>
          <label>
            {t("settings.protocol")}
            <SettingsSelect
              width="fill"
              value={form.protocol}
              options={[
                { value: "openai-chat", label: "OpenAI Chat Completions" },
                { value: "anthropic-messages", label: "Anthropic Messages" },
              ]}
              onChange={(v) => update("protocol", v as ModelProtocol)}
            />
          </label>
          <label>
            {t("settings.contextInputBudget")}
            <input
              type="number"
              min={16000}
              max={2000000}
              value={form.contextInputBudget}
              onChange={(e) => update("contextInputBudget", e.target.value)}
            />
          </label>
          {form.protocol === "anthropic-messages" && (
            <label className="service-check">
              <input
                type="checkbox"
                checked={form.promptCaching}
                onChange={(e) => update("promptCaching", e.target.checked)}
              />
              {t("settings.promptCaching")}
            </label>
          )}
          <ServiceHeadersEditor
            value={form.headers}
            onChange={(v) => update("headers", v)}
          />
        </section>
      )}
    </>
  );
}
