import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type {
  AgentConnection,
  ConnectionAdapterDescriptor,
  ModelProtocol,
  VendorAccountProvider,
} from "@yomni/contracts";
import { subscriptionModelProfileId } from "@yomni/contracts";
import { Button, Input, Select, Switch } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { SupplierCatalogRow } from "@yomni/ui/model-supplier";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { ArrowLeft, Eye, EyeOff, Search } from "@yomni/ui/icons";
import { Form } from "@yomni/ui/settings";
import { VendorLoginContent } from "./VendorLoginDialog";
import {
  supplierDirectory,
  type SupplierDirectoryEntry,
} from "./supplier-directory";
import "./supplier-add.css";

export function SupplierAddDialog({
  onClose,
  onAdded,
}: {
  onClose(): void;
  onAdded(profileId: string): Promise<void>;
}) {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const [query, setQuery] = useState("");
  const [accounts, setAccounts] = useState<readonly VendorAccountProvider[]>(
    [],
  );
  const [adapters, setAdapters] = useState<
    readonly ConnectionAdapterDescriptor[]
  >([]);
  const [connections, setConnections] = useState<readonly AgentConnection[]>(
    [],
  );
  const [selected, setSelected] = useState<SupplierDirectoryEntry>();
  const [step, setStep] = useState<"directory" | "connect" | "api" | "login">(
    "directory",
  );
  const [login, setLogin] = useState<VendorAccountProvider>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [protocol, setProtocol] = useState<ModelProtocol>("openai-chat");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [manualId, setManualId] = useState("");
  const [manualIds, setManualIds] = useState<readonly string[]>([]);
  const [available, setAvailable] = useState<readonly string[]>([]);
  const [models, setModels] = useState<readonly string[]>([]);
  const [fetched, setFetched] = useState(false);
  useEffect(() => {
    let active = true;
    void Promise.allSettled([
      services.accounts.list(),
      services.connections.adapters(),
      services.connections.list(),
    ]).then(([vendors, types, rows]) => {
      if (!active) return;
      if (vendors.status === "fulfilled") setAccounts(vendors.value);
      if (types.status === "fulfilled") setAdapters(types.value);
      if (rows.status === "fulfilled") setConnections(rows.value);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [services]);
  const directory = useMemo(
    () => supplierDirectory(accounts, adapters),
    [accounts, adapters],
  );
  const matches = directory.filter((entry) =>
    `${entry.name} ${entry.id}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      console.warn("Supplier setup failed", cause);
      setError(
        t(
          step === "api"
            ? "suppliers.connectionFailed"
            : "suppliers.signInRequired",
          {
            defaultValue:
              step === "api"
                ? "Could not connect. Check the address and credentials, retry, or add a model ID manually."
                : "Sign in to your CLI subscription account, then retry this connection.",
          },
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  function choose(entry: SupplierDirectoryEntry) {
    setSelected(entry);
    setName(entry.id === "custom" ? "" : entry.name);
    setBaseUrl(entry.preset?.baseUrl ?? "");
    setProtocol(entry.preset?.protocol ?? "openai-chat");
    setApiKey("");
    setAvailable([]);
    setModels([]);
    setManualId("");
    setManualIds([]);
    setFetched(false);
    setError("");
    setStep(entry.accounts.length || entry.adapters.length ? "connect" : "api");
  }
  function addManual() {
    const ids = manualId
      .split(/[\n,]/)
      .map((id) => id.trim())
      .filter(Boolean);
    if (!ids.length) return;
    setAvailable((current) => [...new Set([...current, ...ids])]);
    setModels((current) => [...new Set([...current, ...ids])]);
    setManualIds((current) => [...new Set([...current, ...ids])]);
    setManualId("");
  }
  async function fetchModels() {
    await perform(async () => {
      const ids = await services.models.discover({
        protocol,
        baseUrl,
        apiKey,
        seedModels: [],
      });
      const added = manualId
        .split(/[\n,]/)
        .map((id) => id.trim())
        .filter(Boolean);
      setAvailable((current) => [...new Set([...current, ...ids, ...added])]);
      setModels((current) =>
        fetched ? current : [...new Set([...current, ...ids.slice(0, 3)])],
      );
      setFetched(true);
      if (!ids.length)
        setError(
          t("suppliers.noModelsReturned", {
            defaultValue:
              "No models were returned. You can add a model ID manually.",
          }),
        );
    });
  }
  async function saveApi() {
    await perform(async () => {
      const ids = manualId
        .split(/[\n,]/)
        .map((id) => id.trim())
        .filter(Boolean);
      const selectedModels = [...new Set([...models, ...ids])];
      if (
        !selected ||
        !name.trim() ||
        !baseUrl.trim() ||
        !selectedModels.length
      )
        return;
      const endpoint = new URL(baseUrl.trim());
      if (!["http:", "https:"].includes(endpoint.protocol))
        throw new Error("Invalid URL");
      const profile = await services.models.save({
        name: name.trim(),
        providerId: selected.id,
        protocol,
        baseUrl: baseUrl.trim(),
        apiKey,
        models: selectedModels,
        availableModels: [...new Set([...available, ...selectedModels])],
        manualModels: [...new Set([...manualIds, ...ids])],
        defaultModel: selectedModels[0] ?? "",
        enabled: true,
      });
      await onAdded(profile.id);
    });
  }
  async function link(connection: AgentConnection) {
    const info = await services.connections.inspect(connection.id);
    if (!info.account.subscription || info.account.state !== "connected")
      throw new Error("Subscription sign-in required");
    const saved = await services.connections.save({
      ...connection,
      subscription: {
        ...connection.subscription,
        enabled: true,
        models:
          connection.subscription?.models ??
          (connection.models.length
            ? connection.models
            : info.models.slice(0, 3).map((m) => m.id)),
      },
    });
    await onAdded(subscriptionModelProfileId(saved.id));
  }
  const connectionChoices = selected
    ? connections.filter((connection) =>
        selected.adapters.some((a) => a.id === connection.adapterId),
      )
    : [];
  useEffect(() => {
    if (step !== "api" || !baseUrl.trim() || !apiKey.trim()) return;
    const timer = setTimeout(() => {
      void fetchModels();
    }, 900);
    return () => clearTimeout(timer);
  }, [step, baseUrl, apiKey, protocol]);
  const manualModels = manualId.split(/[\n,]/).some((id) => id.trim());
  function back() {
    setError("");
    if (
      step === "login" ||
      (step === "api" &&
        selected &&
        (selected.accounts.length || selected.adapters.length))
    )
      setStep("connect");
    else {
      setStep("directory");
      setSelected(undefined);
    }
  }
  return (
    <Dialog
      open
      title={
        step === "directory"
          ? t("suppliers.add", { defaultValue: "Add supplier" })
          : (selected?.name ?? "")
      }
      icon={
        selected ? <ModelBrandIcon model={selected.id} size={22} /> : undefined
      }
      className="supplier-add-dialog"
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      footerStart={
        step !== "directory" ? (
          <Button variant="quiet" size="small" disabled={busy} onClick={back}>
            <ArrowLeft size={14} />
            {t("suppliers.back", { defaultValue: "Back" })}
          </Button>
        ) : undefined
      }
      footer={
        <>
          <Button variant="quiet" disabled={busy} onClick={onClose}>
            {t("settings.cancel")}
          </Button>
          {step === "api" && (
            <Button
              variant="primary"
              disabled={
                busy ||
                !name.trim() ||
                !baseUrl.trim() ||
                (!models.length && !manualModels)
              }
              onClick={() => void saveApi()}
            >
              {t("suppliers.add", { defaultValue: "Add supplier" })}
            </Button>
          )}
        </>
      }
    >
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
      {step === "directory" && (
        <div className="supplier-directory">
          <Input
            label={t("suppliers.searchDirectory", {
              defaultValue: "Search suppliers",
            })}
            hideLabel
            placeholder={t("suppliers.searchDirectory", {
              defaultValue: "Search suppliers",
            })}
            leftIcon={<Search size={14} />}
            value={query}
            onChange={setQuery}
          />
          <div className="supplier-directory-list">
            {matches.map((entry) => (
              <SupplierCatalogRow
                key={entry.id}
                icon={<ModelBrandIcon model={entry.id} size={19} />}
                title={
                  entry.id === "custom"
                    ? t("suppliers.custom", { defaultValue: "Custom supplier" })
                    : entry.name
                }
                description={
                  entry.accounts.length || entry.adapters.length
                    ? entry.preset
                      ? t("suppliers.subscriptionOrApi", {
                          defaultValue: "Subscription account or API key",
                        })
                      : t("suppliers.accountLogin", {
                          defaultValue: "Account sign-in",
                        })
                    : entry.preset?.local
                      ? t("suppliers.localConnection", {
                          defaultValue: "Local connection",
                        })
                      : t("suppliers.apiKey", { defaultValue: "API key" })
                }
                onClick={() => choose(entry)}
              />
            ))}
            {loading && (
              <p role="status">
                {t("suppliers.detecting", {
                  defaultValue: "Checking available connections…",
                })}
              </p>
            )}
            {!loading && !matches.length && (
              <p>
                {t("suppliers.noResults", {
                  defaultValue: "No matching suppliers",
                })}
              </p>
            )}
          </div>
        </div>
      )}
      {step === "connect" && selected && (
        <div className="supplier-connect-choices">
          {connectionChoices
            .filter((connection) => !connection.subscription?.enabled)
            .map((connection) => (
              <SupplierCatalogRow
                key={connection.id}
                icon={<ModelBrandIcon model={selected.id} size={20} />}
                title={t("suppliers.useAccount", {
                  defaultValue: "Use {{name}} account",
                  name: connection.name,
                })}
                {...(connection.inspection?.account.label
                  ? { description: connection.inspection.account.label }
                  : {})}
                disabled={busy}
                onClick={() => void perform(() => link(connection))}
              />
            ))}
          {selected.adapters
            .filter(
              (adapter) =>
                !connectionChoices.some(
                  (connection) =>
                    connection.adapterId === adapter.id &&
                    connection.authentication === "cli",
                ),
            )
            .map((adapter) => (
              <SupplierCatalogRow
                key={adapter.id}
                icon={<ModelBrandIcon model={selected.id} size={20} />}
                title={t("suppliers.useLocalLogin", {
                  defaultValue: "Use {{name}} login",
                  name: adapter.name,
                })}
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    const found = (await services.connections.discover()).find(
                      (installation) =>
                        installation.adapterId === adapter.id &&
                        installation.executable,
                    );
                    if (!found?.executable) throw new Error("CLI unavailable");
                    const connection = await services.connections.save({
                      name: selected.name,
                      adapterId: adapter.id,
                      executable: found.executable,
                      authentication: "cli",
                      enabled: false,
                      models: [],
                    });
                    setConnections((rows) => [...rows, connection]);
                    await link(connection);
                  })
                }
              />
            ))}
          {selected.accounts.slice(0, 1).map((vendor) => (
            <SupplierCatalogRow
              key={vendor.id}
              icon={<ModelBrandIcon model={selected.id} size={20} />}
              title={t("suppliers.signInAnother", {
                defaultValue: "Sign in to another account",
              })}
              {...(selected.accounts.length > 1
                ? { description: vendor.name }
                : {})}
              disabled={busy}
              onClick={() => {
                setLogin(vendor);
                setStep("login");
              }}
            />
          ))}
          {selected.preset && (
            <SupplierCatalogRow
              icon={<ModelBrandIcon model={selected.id} size={20} />}
              title={t("suppliers.connectApi", {
                defaultValue: "Connect with an API key",
              })}
              disabled={busy}
              onClick={() => {
                setError("");
                setStep("api");
              }}
            />
          )}
        </div>
      )}
      {step === "login" && login && (
        <VendorLoginContent
          vendor={login}
          zh={i18n.language.startsWith("zh")}
          onDone={async (accountId) => {
            await services.accounts.refresh(accountId);
            await onAdded(accountId);
          }}
        />
      )}
      {step === "api" && (
        <div className="supplier-api-fields">
          <Form columns={1}>
            <Input
              label={t("settings.profileName")}
              value={name}
              maxLength={80}
              onChange={setName}
            />
            <Input
              label={t("settings.baseUrl")}
              value={baseUrl}
              type="url"
              onChange={(value) => {
                setBaseUrl(value);
                setFetched(false);
              }}
            />
            <Input
              label={t("settings.apiKey")}
              value={apiKey}
              type={showKey ? "text" : "password"}
              autoComplete="off"
              onChange={(value) => {
                setApiKey(value);
                setFetched(false);
              }}
              rightIcon={
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label={t(
                    showKey ? "settings.hideKey" : "settings.showKey",
                  )}
                  onClick={() => setShowKey(!showKey)}
                >
                  {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </Button>
              }
            />
            <Select
              label={t("settings.protocol")}
              value={protocol}
              options={[
                { value: "openai-chat", label: "OpenAI Chat Completions" },
                { value: "anthropic-messages", label: "Anthropic Messages" },
              ]}
              onValueChange={(value) => {
                setProtocol(value as ModelProtocol);
                setFetched(false);
              }}
            />
          </Form>
          <div className="supplier-add-model-toolbar">
            <strong>{t("models.available")}</strong>
            <Button
              variant="outline"
              size="small"
              disabled={busy || !baseUrl.trim()}
              onClick={() => void fetchModels()}
            >
              {t("models.fetch")}
            </Button>
          </div>
          {available.length > 0 && (
            <div className="supplier-add-models">
              {available.map((id) => (
                <div key={id}>
                  <span>{id}</span>
                  <Switch
                    label={id}
                    checked={models.includes(id)}
                    disabled={busy}
                    onCheckedChange={(enabled) =>
                      setModels((current) =>
                        enabled
                          ? [...current, id]
                          : current.filter((model) => model !== id),
                      )
                    }
                  />
                </div>
              ))}
            </div>
          )}
          <div className="supplier-manual-model">
            <Input
              label={t("suppliers.modelId", { defaultValue: "Model ID" })}
              value={manualId}
              onChange={setManualId}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addManual();
                }
              }}
            />
            <Button
              variant="outline"
              size="small"
              disabled={busy || !manualModels}
              onClick={addManual}
            >
              {t("models.addModel")}
            </Button>
          </div>
          {fetched && available.length > 0 && (
            <span role="status" className="supplier-model-count">
              {t("suppliers.modelCount", {
                defaultValue: "{{count}} models",
                count: available.length,
              })}
            </span>
          )}
        </div>
      )}
    </Dialog>
  );
}
