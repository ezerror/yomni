import { useState } from "react";
import { Eye, EyeOff } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import { MODEL_PROVIDER_PRESETS } from "@anypal/model-catalog";
import type { ModelProtocol } from "@anypal/contracts";
import { Button, DialogInset, Input, Select, ToggleRow } from "@anypal/ui";
import { Form, FormItem } from "@anypal/ui/settings";
import { ServiceHeadersEditor } from "./ServiceHeadersEditor";
import { ModelBrandIcon } from "../../../components/ModelBrandIcon";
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
      <Form columns={2}>
        <FormItem label={t("models.service")} labelTone="muted">
          <Select
            label={t("models.service")}
            value={form.providerId}
            options={MODEL_PROVIDER_PRESETS.filter(
              (p) => form.purpose === "chat" || p.protocol === "openai-chat",
            ).map((p) => ({
              value: p.id,
              label: p.name,
              icon: <ModelBrandIcon model={p.id} size={16} />,
            }))}
            onValueChange={editor.applyPreset}
          />
          <small className="service-endpoint">
            {form.baseUrl || t("models.setEndpoint")}
          </small>
        </FormItem>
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
      </Form>
      {(advanced || form.providerId === "custom") && (
        <DialogInset>
          <Form columns={2}>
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
            {form.purpose === "chat" && (
              <FormItem label={t("settings.protocol")} labelTone="muted">
                <Select
                  label={t("settings.protocol")}
                  value={form.protocol}
                  options={[
                    { value: "openai-chat", label: "OpenAI Chat Completions" },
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
