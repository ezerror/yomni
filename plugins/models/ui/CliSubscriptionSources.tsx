import { useEffect, useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type {
  AgentConnection,
  ConnectionAdapterDescriptor,
} from "@yomni/contracts";
import { Button } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { ManageItem } from "@yomni/ui/manage-item";
import { ModelCard } from "@yomni/ui/model-card";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { RefreshCw } from "@yomni/ui/icons";

export function CliSubscriptionSources({
  addRequest,
  query,
  onChanged,
}: {
  addRequest: number;
  query: string;
  onChanged(): Promise<void>;
}) {
  const services = useApplicationServices();
  const { t } = useTranslation("core");
  const [connections, setConnections] = useState<readonly AgentConnection[]>(
    [],
  );
  const [adapters, setAdapters] = useState<
    readonly ConnectionAdapterDescriptor[]
  >([]);
  const lastAdd = useRef(addRequest);
  const [picker, setPicker] = useState(false);
  const [expanded, setExpanded] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function refresh() {
    const [rows, types] = await Promise.all([
      services.connections.list(),
      services.connections.adapters(),
    ]);
    setConnections(rows);
    setAdapters(types);
  }
  useEffect(() => {
    void refresh().catch(() => setError(t("connections.loadFailed")));
  }, []);
  useEffect(() => {
    if (addRequest !== lastAdd.current) setPicker(true);
    lastAdd.current = addRequest;
  }, [addRequest]);
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
      await onChanged();
    } catch (cause) {
      console.warn("Subscription source update failed", cause);
      setError(t("models.subscriptionFailed"));
    } finally {
      setBusy(false);
    }
  }
  async function link(connection: AgentConnection) {
    const info = await services.connections.inspect(connection.id);
    if (!info.account.subscription || info.account.state !== "connected")
      throw new Error("Subscription sign-in required");
    await services.connections.save({
      ...connection,
      subscription: {
        enabled: true,
        models:
          connection.subscription?.models ??
          (connection.models.length
            ? connection.models
            : info.models.map((m) => m.id)),
      },
    });
    setPicker(false);
  }
  const candidates = connections.filter((c) =>
    adapters.some(
      (a) => a.id === c.adapterId && a.capabilities.subscriptionInference,
    ),
  );
  return (
    <>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
      {candidates
        .filter(
          (c) =>
            c.subscription &&
            [c.name, ...c.subscription.models]
              .join(" ")
              .toLowerCase()
              .includes(query.toLowerCase()),
        )
        .map((connection) => (
          <div className="subscription-source" key={connection.id}>
            <ManageItem
              variant="card"
              iconBare
              icon={
                <ModelBrandIcon
                  model={
                    adapters.find((a) => a.id === connection.adapterId)
                      ?.providerId ?? ""
                  }
                  size={20}
                />
              }
              title={connection.name}
              description={t("models.subscriptionSource")}
              enabled={connection.subscription!.enabled}
              disabled={busy}
              onEnabledChange={(enabled) =>
                void perform(async () => {
                  await services.connections.save({
                    ...connection,
                    subscription: { ...connection.subscription!, enabled },
                  });
                })
              }
              actions={
                <>
                  <Button
                    variant="quiet"
                    size="icon"
                    title={t("models.fetch")}
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        await services.connections.inspect(connection.id);
                      })
                    }
                  >
                    <RefreshCw size={14} />
                  </Button>
                  <Button
                    variant="quiet"
                    size="small"
                    disabled={busy}
                    aria-expanded={expanded === connection.id}
                    onClick={() =>
                      setExpanded(
                        expanded === connection.id ? "" : connection.id,
                      )
                    }
                  >
                    {t("models.available")}
                  </Button>
                </>
              }
            />
            {expanded === connection.id && (
              <div className="subscription-model-list">
                {(connection.inspection?.models ?? []).map((model) => (
                  <ModelCard
                    key={model.id}
                    id={model.id}
                    title={model.name}
                    density="compact"
                    icon={<ModelBrandIcon model={model.id} size={16} />}
                    disabled={busy}
                    enabled={connection.subscription!.models.includes(model.id)}
                    onEnabledChange={(enabled) =>
                      void perform(async () => {
                        const ids = connection.subscription!.models;
                        await services.connections.save({
                          ...connection,
                          subscription: {
                            ...connection.subscription!,
                            models: enabled
                              ? [...ids, model.id]
                              : ids.filter((id) => id !== model.id),
                          },
                        });
                      })
                    }
                  />
                ))}
              </div>
            )}
          </div>
        ))}
      {picker && (
        <Dialog
          open
          title={t("models.useCliSubscription")}
          onOpenChange={(open) => {
            if (!busy) setPicker(open);
          }}
        >
          {error && <DialogNotice tone="error">{error}</DialogNotice>}
          <div className="subscription-picker">
            {candidates.map((c) => (
              <Button
                key={c.id}
                variant="outline"
                disabled={busy}
                onClick={() => void perform(() => link(c))}
              >
                {c.name}
              </Button>
            ))}
            {adapters
              .filter(
                (a) =>
                  a.capabilities.subscriptionInference &&
                  !candidates.some(
                    (c) => c.adapterId === a.id && c.authentication === "cli",
                  ),
              )
              .map((adapter) => (
                <Button
                  key={adapter.id}
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      const installations =
                        await services.connections.discover();
                      const found = installations.find(
                        (item) =>
                          item.adapterId === adapter.id && item.executable,
                      );
                      if (!found?.executable)
                        throw new Error("Install and sign in to the CLI first");
                      const connection = await services.connections.save({
                        name: adapter.name,
                        adapterId: adapter.id,
                        executable: found.executable,
                        authentication: "cli",
                        enabled: false,
                        models: [],
                      });
                      await link(connection);
                    })
                  }
                >
                  {t("models.useLocalLogin", { name: adapter.name })}
                </Button>
              ))}
          </div>
        </Dialog>
      )}
    </>
  );
}
