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
import { ModelBrandIcon, modelBrandFamily } from "@yomni/ui/model-brand-icon";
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
      // Generic ACP adapters share a protocol, but represent distinct providers.
      brand: adapter.providerId === "custom" ? adapter.id : adapter.providerId,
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
  const [selected, pick] = useState("");
  type Entry = (typeof choices)[number];
  const byBrand = new Map<string, Entry[]>();
  for (const item of choices) {
    const family =
      item.category === "custom" ? item.key : modelBrandFamily(item.brand);
    const group = byBrand.get(family) ?? [];
    group.push(item);
    byBrand.set(family, group);
  }
  const selectedMethods = byBrand.get(selected);
  const popular =
    purpose === "chat"
      ? ["openai", "anthropic", "gemini", "deepseek"]
      : ["openai", "qwen", "ollama", "local"];
  const featured =
    category === "all" && !query.trim()
      ? popular.filter((key) => byBrand.has(key))
      : [];
  const custom = choices.find((item) => item.category === "custom");
  function brandButton(key: string, large = false) {
    const group = byBrand.get(key)!;
    const entry = group.find((item) => item.category === "api") ?? group[0]!;
    const label =
      group.length === 1 ? entry.name : entry.name.replace(/\s*[(（].*$/, "");
    return (
      <Button
        key={key}
        variant="quiet"
        onClick={() =>
          group.length === 1 ? onChoose(entry.choice) : pick(key)
        }
      >
        {entry.choice.kind === "local" ? (
          <Cpu size={large ? 28 : 20} />
        ) : (
          <ModelBrandIcon model={entry.brand} size={large ? 29 : 22} />
        )}
        <span className="model-provider-choice-name">
          <strong>{entry.choice.kind === "local" ? "ONNX" : label}</strong>
          {!large && (
            <small>
              {[...new Set(group.map((item) => item.method))].join(" · ")}
            </small>
          )}
        </span>
        {!large && <ChevronRight size={14} />}
      </Button>
    );
  }
  return (
    <Dialog
      open
      size="wide"
      className="model-provider-directory-dialog yomni-dialog-studio"
      title={zh ? "新增供应商" : "Add provider"}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      headerActions={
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
                pick("");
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
      }
      footerStart={
        selectedMethods ? (
          <Button variant="quiet" onClick={() => pick("")}>
            {zh ? "返回" : "Back"}
          </Button>
        ) : (
          custom && (
            <Button variant="quiet" onClick={() => onChoose(custom.choice)}>
              {zh ? "自定义接口" : "Custom endpoint"}
            </Button>
          )
        )
      }
    >
      <div className="model-provider-directory">
        {selectedMethods ? (
          <>
            <div className="model-method-banner">
              <ModelBrandIcon model={selectedMethods[0]!.brand} size={34} />
              <h3>{zh ? "选择接入方式" : "Choose how to connect"}</h3>
            </div>
            <div className="model-provider-grid model-methods">
              {selectedMethods.map((item) => (
                <Button
                  variant="quiet"
                  key={item.key}
                  onClick={() => onChoose(item.choice)}
                >
                  <ModelBrandIcon model={item.brand} size={21} />
                  <span className="model-provider-choice-name">
                    <strong>{item.name}</strong>
                    <small>{item.method}</small>
                  </span>
                  <ChevronRight size={14} />
                </Button>
              ))}
            </div>
          </>
        ) : (
          <>
            <Input
              label={zh ? "搜索提供商" : "Search providers"}
              hideLabel
              autoFocus
              leftIcon={<Search size={14} />}
              placeholder={zh ? "搜索提供商" : "Search providers"}
              value={query}
              onChange={setQuery}
            />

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
            <section key={purpose + category + query}>
              {featured.length > 0 && (
                <>
                  <small>{zh ? "常用" : "Popular"}</small>
                  <div className="model-featured">
                    {featured.map((key) => brandButton(key, true))}
                  </div>
                  <small>{zh ? "更多供应商" : "More providers"}</small>
                </>
              )}
              <div className="model-provider-grid">
                {[...byBrand.keys()]
                  .filter(
                    (key) =>
                      !featured.includes(key) &&
                      (key !== custom?.key || !!query || category === "custom"),
                  )
                  .map((key) => brandButton(key))}
              </div>
              {!choices.length && (
                <p className="muted">
                  {zh ? "没有匹配的供应商" : "No matching providers"}
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}
