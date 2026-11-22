import { useState } from "react";
import { Cpu, Eye, EyeOff } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import {
  MODEL_PROVIDER_PRESETS,
  providerSupportsPurpose,
} from "@yomni/model-catalog";
import type { ModelProtocol } from "@yomni/contracts";
import { Button, Input, Select, ToggleRow } from "@yomni/ui/primitives";
import { DialogInset } from "@yomni/ui/dialog";
import { Form, FormItem } from "@yomni/ui/settings";
import { ServiceHeadersEditor } from "./ServiceHeadersEditor";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import type { useServiceProfileForm } from "./useServiceProfileForm";

export function ServiceProfileFields({
  editor,
  advanced,
  localMode = false,
  onServiceChange,
  connectionOnly = false,
}: {
  editor: ReturnType<typeof useServiceProfileForm>;
  advanced: boolean;
  localMode?: boolean;
  onServiceChange?: (value: string) => void;
  connectionOnly?: boolean;
}) {
  const { t } = useTranslation("core");
  const { form, update } = editor;
  const [showKey, setShowKey] = useState(false);
  const presets = MODEL_PROVIDER_PRESETS.filter(
    (preset) =>
      providerSupportsPurpose(preset, form.purpose) ||
      preset.id === form.providerId,
  );
  const options = presets.map((preset) => ({
    value: preset.id,
    label: preset.name,
    icon: <ModelBrandIcon model={preset.id} size={16} />,
  }));
  if (!options.some((option) => option.value === form.providerId)) {
    options.push({
      value: form.providerId,
      label: form.name,
      icon: <ModelBrandIcon model={form.providerId} size={16} />,
    });
  }
  if (form.purpose === "embedding" && onServiceChange) {
    options.unshift({
      value: "onnx",
      label: t("embeddingModels.onnx"),
      icon: <Cpu size={16} />,
    });
  }
  return (
    <>
      <Form columns={localMode || connectionOnly ? 1 : 2}>
        {!connectionOnly && (
          <FormItem label={t("models.service")} labelTone="muted">
            <Select
              label={t("models.service")}
              value={localMode ? "onnx" : form.providerId}
              options={options}
              onValueChange={onServiceChange ?? editor.applyPreset}
            />
            {!localMode && (
              <small className="service-endpoint">
                {form.baseUrl || t("models.setEndpoint")}
              </small>
            )}
          </FormItem>
        )}
        {connectionOnly && (
          <FormItem label={t("settings.baseUrl")} labelTone="muted">
            <Input
              label={t("settings.baseUrl")}
              hideLabel
              type="url"
              value={form.baseUrl}
              onChange={(value) => update("baseUrl", value)}
            />
          </FormItem>
        )}
        {!localMode && (
          <FormItem label={t("settings.apiKey")} labelTone="muted">
            <Input
              label={t("settings.apiKey")}
              hideLabel
              type={showKey ? "text" : "password"}
              value={form.apiKey}
              autoComplete="off"
              placeholder={t("settings.apiKeyHint")}
              onChange={(value) => update("apiKey", value)}
              rightIcon={
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label={t(
                    showKey ? "settings.hideKey" : "settings.showKey",
                  )}
                  onClick={() => setShowKey(!showKey)}
                >
                  {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                </Button>
              }
            />
          </FormItem>
        )}
      </Form>
      {!localMode &&
        (advanced || (!connectionOnly && form.providerId === "custom")) && (
          <DialogInset>
            <Form columns={2}>
              {!connectionOnly && (
                <>
                  <FormItem label={t("settings.profileName")} labelTone="muted">
                    <Input
                      label={t("settings.profileName")}
                      hideLabel
                      value={form.name}
                      onChange={(value) => update("name", value)}
                    />
                  </FormItem>
                  <FormItem label={t("settings.baseUrl")} labelTone="muted">
                    <Input
                      label={t("settings.baseUrl")}
                      hideLabel
                      type="url"
                      value={form.baseUrl}
                      placeholder="https://api.example.com/v1"
                      onChange={(value) => update("baseUrl", value)}
                    />
                  </FormItem>
                </>
              )}
              {form.purpose === "chat" && (
                <FormItem label={t("settings.protocol")} labelTone="muted">
                  <Select
                    label={t("settings.protocol")}
                    value={form.protocol}
                    options={[
                      {
                        value: "openai-chat",
                        label: "OpenAI Chat Completions",
                      },
                      {
                        value: "openai-responses",
                        label: "OpenAI Responses",
                      },
                      {
                        value: "anthropic-messages",
                        label: "Anthropic Messages",
                      },
                    ]}
                    onValueChange={(value) =>
                      update("protocol", value as ModelProtocol)
                    }
                  />
                </FormItem>
              )}
              {form.purpose === "chat" && (
                <FormItem
                  label={t("settings.contextInputBudget")}
                  labelTone="muted"
                >
                  <Input
                    label={t("settings.contextInputBudget")}
                    hideLabel
                    type="number"
                    min={16000}
                    max={2000000}
                    value={form.contextInputBudget}
                    onChange={(value) => update("contextInputBudget", value)}
                  />
                </FormItem>
              )}
              {form.protocol === "anthropic-messages" && (
                <FormItem label={t("settings.promptCaching")} span="full">
                  <ToggleRow
                    label={t("settings.promptCaching")}
                    checked={form.promptCaching}
                    onCheckedChange={(checked) =>
                      update("promptCaching", checked)
                    }
                  />
                </FormItem>
              )}
              <div className="service-headers-form-item">
                <ServiceHeadersEditor
                  value={form.headers}
                  onChange={(value) => update("headers", value)}
                />
              </div>
            </Form>
          </DialogInset>
        )}
    </>
  );
}
