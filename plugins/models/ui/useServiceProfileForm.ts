import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  AgentHarnessOption,
  ModelProfile,
  ModelProtocol,
  ModelRuntimeBudget,
  ModelConfiguration,
} from "@yomni/contracts";
import { MODEL_PROVIDER_PRESETS } from "@yomni/model-catalog";
import { refreshedModelCandidates } from "./model-candidates";

export interface ServiceProfileForm {
  readonly purpose: "chat" | "embedding";
  readonly providerId: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly modelConfigurations: Readonly<Record<string, ModelConfiguration>>;
  readonly modelBudgets: Readonly<Record<string, ModelRuntimeBudget>>;
  readonly contextInputBudget: string;
  readonly promptCaching: boolean;
  readonly name: string;
  readonly protocol: ModelProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly models: string;
  readonly availableModels: readonly string[];
  readonly manualModels: readonly string[];
}
const initialForm: ServiceProfileForm = {
  purpose: "chat",
  providerId: "openai",
  headers: {},
  modelConfigurations: {},
  modelBudgets: {},
  contextInputBudget: "48000",
  promptCaching: false,
  name: "OpenAI",
  protocol: "openai-chat",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  models: "",
  availableModels: [],
  manualModels: [],
};
export const selectedModelIds = (value: string): string[] => [
  ...new Set(
    value
      .split(/\r?\n|,/)
      .map((v) => v.trim())
      .filter(Boolean),
  ),
];

export function useServiceProfileForm(
  profile: ModelProfile | null,
  onSaved: (close: boolean, profileId: string) => Promise<void>,
  purpose: "chat" | "embedding" = "chat",
  initialPreset?: string,
  autoDiscover = true,
) {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const [form, setForm] = useState<ServiceProfileForm>(() =>
    profile
      ? {
          purpose: profile.purpose ?? "chat",
          providerId: profile.providerId ?? "custom",
          headers: profile.headers ?? {},
          modelConfigurations: profile.modelConfigurations ?? {},
          modelBudgets: profile.modelBudgets ?? {},
          name: profile.name,
          contextInputBudget: String(profile.contextInputBudget ?? 48000),
          promptCaching: profile.promptCaching ?? false,
          protocol: profile.protocol,
          baseUrl: profile.baseUrl,
          apiKey: "",
          models: profile.models.join("\n"),
          availableModels:
            profile.purpose === "embedding"
              ? [
                  ...new Set([
                    ...profile.models,
                    ...(profile.manualModels ?? []),
                  ]),
                ]
              : (profile.availableModels ?? profile.models),
          manualModels:
            profile.manualModels ??
            (profile.purpose === "embedding" ? profile.models : []),
        }
      : (() => {
          const preset = MODEL_PROVIDER_PRESETS.find(
            (item) => item.id === initialPreset,
          );
          return {
            ...initialForm,
            purpose,
            ...(preset
              ? {
                  providerId: preset.id,
                  name: preset.name,
                  baseUrl: preset.baseUrl,
                  protocol: preset.protocol,
                }
              : {}),
          };
        })(),
  );
  const [operation, setOperation] = useState<"discover" | "edit">();
  const busy = operation !== undefined;
  const lock = useRef(false);
  const revision = useRef(0);
  useEffect(
    () => () => {
      revision.current++;
    },
    [],
  );
  const [status, setStatus] = useState("");
  const [error, setError] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [discovered, setDiscovered] = useState<readonly string[]>([]);
  function update<K extends keyof ServiceProfileForm>(
    key: K,
    value: ServiceProfileForm[K],
  ): void {
    setForm((current) => ({ ...current, [key]: value }));
    setDirty(true);
    setError(false);
    setStatus("");
    if (["baseUrl", "apiKey", "protocol"].includes(key)) {
      revision.current++;
      setDiscovered([]);
    }
  }
  function applyPreset(value: string): void {
    revision.current++;
    const preset = MODEL_PROVIDER_PRESETS.find((item) => item.id === value);
    if (!preset) return;
    setForm({
      ...initialForm,
      purpose: form.purpose,
      providerId: value,
      name: preset.name,
      protocol: form.purpose === "embedding" ? "openai-chat" : preset.protocol,
      baseUrl: preset.baseUrl,
    });
    setDirty(true);
    setDiscovered([]);
    setStatus("");
    setError(false);
  }
  async function perform(
    run: () => Promise<void>,
    kind: "discover" | "edit" = "edit",
  ): Promise<boolean> {
    if (lock.current) return false;
    lock.current = true;
    setOperation(kind);
    setStatus("");
    setError(false);
    try {
      await run();
      return true;
    } catch (cause) {
      setError(true);
      console.warn("Model service operation failed", cause);
      setStatus(
        i18n.language.startsWith("zh")
          ? "未能完成操作，请检查连接配置后重试。"
          : "Could not complete this operation. Check the connection settings and retry.",
      );
      return false;
    } finally {
      lock.current = false;
      setOperation(undefined);
    }
  }
  function validateConnection() {
    try {
      const url = new URL(form.baseUrl);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error();
    } catch {
      throw new Error(t("models.invalidUrl"));
    }
  }
  const connection = () => ({
    ...(profile ? { profileId: profile.id } : {}),
    purpose: form.purpose,
    protocol: form.protocol,
    baseUrl: form.baseUrl,
    apiKey: form.apiKey,
    headers: form.headers,
    seedModels: [],
  });
  const save = (close = true) =>
    perform(async () => {
      const models = selectedModelIds(form.models);
      validateConnection();

      const selected = <T>(values: Readonly<Record<string, T>>) =>
        Object.fromEntries(
          Object.entries(values).filter(
            ([id]) => form.availableModels.includes(id) || models.includes(id),
          ),
        );
      const saved = await services.models.save({
        ...form,
        modelConfigurations: selected(form.modelConfigurations),
        modelBudgets: selected(form.modelBudgets),
        contextInputBudget: Number(form.contextInputBudget),
        ...(profile ? { id: profile.id, enabled: profile.enabled } : {}),
        models,
        defaultModel: models[0] ?? "",
      });
      setDirty(false);
      setStatus(t("settings.saved"));
      await onSaved(close, saved.id);
    });
  const fetchModels = () =>
    perform(async () => {
      validateConnection();
      const request = revision.current;
      const values = await services.models.discover(connection());
      if (request !== revision.current) return;
      setDiscovered(values);
      update(
        "availableModels",
        refreshedModelCandidates(
          values,
          selectedModelIds(form.models),
          form.manualModels,
        ),
      );
      setStatus(t("settings.modelsFetched", { count: values.length }));
    }, "discover");
  const autoFetch = useRef(fetchModels);
  autoFetch.current = fetchModels;
  useEffect(() => {
    if (!autoDiscover || form.purpose === "embedding" || !form.apiKey.trim())
      return;
    const timer = setTimeout(() => {
      void autoFetch.current();
    }, 900);
    return () => clearTimeout(timer);
  }, [form.apiKey, form.baseUrl, form.protocol, form.purpose, autoDiscover]);
  const test = (model: string, harness?: AgentHarnessOption) =>
    perform(async () => {
      validateConnection();
      if (!model) throw new Error(t("models.chooseDefault"));
      const result = await services.models.test({
        ...connection(),
        model,
        ...(harness
          ? {
              harnessRoute: {
                protocol:
                  harness.protocol === "openai-chat" || !harness.protocol
                    ? "model-adapter"
                    : harness.protocol,
                ...(harness.protocol
                  ? {
                      endpoint:
                        form.modelConfigurations[model]?.protocolEndpoints?.[
                          harness.protocol
                        ] ?? null,
                    }
                  : {}),
              },
            }
          : {}),
      });
      if (harness) {
        setError(result.routeCheck !== "passed");
        setStatus(
          t(`models.routeCheck.${result.routeCheck ?? "unsupported"}`, {
            harness: harness.name,
            ms: result.elapsedMs,
          }),
        );
        return;
      }
      setStatus(
        t("models.testSuccess", { model: result.model, ms: result.elapsedMs }),
      );
    });
  return {
    dirty,
    harnesses: profile?.harnesses ?? [],
    form,
    update,
    presetId: form.providerId,
    applyPreset,
    busy,
    discovering: operation === "discover",
    status,
    error,
    save,
    fetchModels,
    test,
    discovered,
  };
}
