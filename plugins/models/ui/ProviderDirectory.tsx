import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  MODEL_PROVIDER_PRESETS,
  providerSupportsPurpose,
} from "@yomni/model-catalog";
import type {
  ConnectionAdapterDescriptor,
  VendorAccountProvider,
} from "@yomni/contracts";
import { Input } from "@yomni/ui/primitives";
import { ModelButton as Button } from "@yomni/ui/model-controls";
import { Dialog } from "@yomni/ui/dialog";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { Search, ChevronRight, Cpu } from "@yomni/ui/icons";

export type ProviderChoice =
  | { kind: "api"; id: string; purpose: "chat" | "embedding" }
  | { kind: "local" }
  | { kind: "account"; vendor: VendorAccountProvider }
  | { kind: "cli"; adapter: ConnectionAdapterDescriptor };
export function ProviderDirectory({
  vendors,
  adapters,
  onChoose,
  onClose,
  initialPurpose = "chat",
}: {
  vendors: readonly VendorAccountProvider[];
  adapters: readonly ConnectionAdapterDescriptor[];
  onChoose(choice: ProviderChoice): void;
  onClose(): void;
  initialPurpose?: "chat" | "embedding";
}) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [purpose, setPurpose] = useState(initialPurpose);
  const categories = [
    ["all", zh ? "全部" : "All"],
    ["account", zh ? "订阅账户" : "Subscriptions"],
    ["api", "API"],
    ["coding", "Coding Plan"],
    ["local", zh ? "本地服务" : "Local services"],
    ["cli", "CLI"],
    ["custom", zh ? "自定义" : "Custom"],
  ];
  const choices = [
    ...(purpose === "chat" ? vendors : []).map((vendor) => ({
      key: `account:${vendor.id}`,
      name: vendor.name,
      brand: vendor.id,
      category: "account",
      method: zh ? "账户登录" : "Sign in",
      choice: { kind: "account", vendor } as ProviderChoice,
    })),
    ...MODEL_PROVIDER_PRESETS.filter((preset) =>
      providerSupportsPurpose(preset, purpose),
    ).map((preset) => ({
      key: `api:${preset.id}`,
      name: preset.name,
      brand: preset.id,
      category: preset.local
        ? "local"
        : preset.id === "custom"
          ? "custom"
          : /coding|plan/i.test(preset.id)
            ? "coding"
            : "api",
      method: preset.local
        ? zh
          ? "服务地址"
          : "Endpoint"
        : t("settings.apiKey"),
      choice: { kind: "api", id: preset.id, purpose } as ProviderChoice,
    })),
    ...(purpose === "chat" ? adapters : []).map((adapter) => ({
      key: `cli:${adapter.id}`,
      name: adapter.name,
      brand: adapter.providerId,
      category: "cli",
      method: "CLI",
      choice: { kind: "cli", adapter } as ProviderChoice,
    })),
    ...(purpose === "embedding"
      ? [
          {
            key: "local:embeddings",
            name: zh ? "本地向量模型" : "Local embeddings",
            brand: "local",
            category: "local",
            method: "ONNX",
            choice: { kind: "local" } as ProviderChoice,
          },
        ]
      : []),
  ].filter(
    (item) =>
      (category === "all" || item.category === category) &&
      `${item.name} ${item.method}`.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <Dialog
      open
      size="wide"
      className="model-provider-directory-dialog"
      title={zh ? "新增供应商" : "Add provider"}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <div
        className="model-provider-purpose"
        role="group"
        aria-label={zh ? "模型用途" : "Model purpose"}
      >
        {(["chat", "embedding"] as const).map((value) => (
          <Button
            key={value}
            variant="quiet"
            size="small"
            aria-pressed={purpose === value}
            onClick={() => {
              setPurpose(value);
              setCategory("all");
              setQuery("");
            }}
          >
            {value === "chat"
              ? zh
                ? "对话模型"
                : "Chat models"
              : zh
                ? "向量模型"
                : "Embedding models"}
          </Button>
        ))}
      </div>
      <div className="model-provider-directory">
        <nav aria-label={zh ? "类别" : "Categories"}>
          {categories
            .filter(
              ([value]) =>
                purpose === "chat" ||
                !["account", "coding", "cli"].includes(value!),
            )
            .map(([value, label]) => (
              <Button
                key={value}
                variant="quiet"
                aria-pressed={category === value}
                onClick={() => setCategory(value!)}
              >
                {label}
              </Button>
            ))}
        </nav>
        <section>
          <Input
            label={zh ? "搜索提供商" : "Search providers"}
            hideLabel
            autoFocus
            leftIcon={<Search size={14} />}
            placeholder={zh ? "搜索提供商" : "Search providers"}
            value={query}
            onChange={setQuery}
          />
          <div className="model-provider-grid">
            {choices.map((item) => (
              <Button
                variant="quiet"
                key={item.key}
                onClick={() => onChoose(item.choice)}
              >
                {item.choice.kind === "local" ? (
                  <Cpu size={18} />
                ) : (
                  <ModelBrandIcon model={item.brand} size={18} />
                )}
                <span className="model-provider-choice-name">
                  <strong>{item.name}</strong>
                  <small>{item.method}</small>
                </span>
                <ChevronRight size={14} />
              </Button>
            ))}
          </div>
          {!choices.length && (
            <p className="muted">
              {zh ? "没有匹配的提供商" : "No matching providers"}
            </p>
          )}
        </section>
      </div>
    </Dialog>
  );
}
