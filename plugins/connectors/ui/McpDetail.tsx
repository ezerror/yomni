import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useState, useEffect } from "react";
import { ArrowLeft, Wrench } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import type { McpServerStatus, ConfigurationScope } from "@yomni/contracts";
import { Button, Input, Select, Textarea, Switch } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import {
  Form,
  FormItem,
  SettingsDisclosure,
  SettingsLeaveGuard,
} from "@yomni/ui/settings";
import { ExtensionIcon } from "./ExtensionVisuals";
import { ToolOverrides } from "./ToolOverrides";
import { ConnectorIcon } from "./ConnectorIcon";

export function McpDetail({
  item,
  scope,
  busy,
  onBack,
  perform,
  connectorMode = false,
  readOnlyConfiguration = false,
}: {
  item?: McpServerStatus | undefined;
  scope: ConfigurationScope;
  busy: boolean;
  onBack(): void;
  perform(action: () => Promise<void>): Promise<void>;
  connectorMode?: boolean;
  readOnlyConfiguration?: boolean;
}): React.JSX.Element {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [name, setName] = useState(item?.name ?? "");
  const [url, setUrl] = useState(item?.url ?? "");
  const [transport, setTransport] = useState(
    item?.transport ?? (item?.command ? "stdio" : "http"),
  );
  const [oauthEnabled, setOauthEnabled] = useState(!!item?.oauth);
  const [clientId, setClientId] = useState(item?.oauth?.clientId ?? "");
  const [scopes, setScopes] = useState(item?.oauth?.scopes?.join(" ") ?? "");
  const [callbackPort, setCallbackPort] = useState(
    item?.oauth?.callbackPort ? String(item.oauth.callbackPort) : "",
  );
  const [loginBusy, setLoginBusy] = useState(false);
  const authorizing = loginBusy || item?.authState === "authorizing";
  const [command, setCommand] = useState(item?.command ?? "");
  const [args, setArgs] = useState(JSON.stringify(item?.args ?? []));
  const [env, setEnv] = useState(JSON.stringify(item?.env ?? {}, null, 2));
  const [cwd, setCwd] = useState(item?.cwd ?? "");
  const [headers, setHeaders] = useState(
    JSON.stringify(item?.headers ?? {}, null, 2),
  );
  const [startup, setStartup] = useState(
    String(item?.startupTimeoutMs ?? 15000),
  );
  const [timeout, setTimeoutValue] = useState(
    String(item?.toolTimeoutMs ?? 60000),
  );
  const [importOpen, setImportOpen] = useState(false);
  const [source, setSource] = useState("");
  const [formError, setFormError] = useState("");
  const [removeOpen, setRemoveOpen] = useState(false);
  const endpointReadOnly =
    !!item && (readOnlyConfiguration || scope.projectId !== null);
  const [configurationLoaded, setConfigurationLoaded] = useState(
    !item || endpointReadOnly,
  );
  useEffect(() => {
    let cancelled = false;
    if (!item || endpointReadOnly) {
      setConfigurationLoaded(true);
      return;
    }
    setConfigurationLoaded(false);
    void services.mcp
      .readConfiguration(item.id)
      .then((config) => {
        if (cancelled) return;
        setName(config.name);
        setUrl(config.url ?? "");
        setTransport(config.transport ?? (config.command ? "stdio" : "http"));
        setOauthEnabled(!!config.oauth);
        setClientId(config.oauth?.clientId ?? "");
        setScopes(config.oauth?.scopes?.join(" ") ?? "");
        setCallbackPort(
          config.oauth?.callbackPort ? String(config.oauth.callbackPort) : "",
        );
        setCommand(config.command ?? "");
        setArgs(JSON.stringify(config.args ?? []));
        setEnv(JSON.stringify(config.env ?? {}, null, 2));
        setCwd(config.cwd ?? "");
        setHeaders(JSON.stringify(config.headers ?? {}, null, 2));
        setStartup(String(config.startupTimeoutMs ?? 15000));
        setTimeoutValue(String(config.toolTimeoutMs ?? 60000));
        setConfigurationLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setFormError(t("mcp.configurationUnavailable"));
      });
    return () => {
      cancelled = true;
    };
  }, [item?.id, endpointReadOnly, scope.projectId]);
  const signature = JSON.stringify([
    name,
    url,
    transport,
    oauthEnabled,
    clientId,
    scopes,
    callbackPort,
    command,
    args,
    env,
    cwd,
    headers,
    startup,
    timeout,
  ]);
  const [baseline, setBaseline] = useState(signature);
  useEffect(() => {
    if (configurationLoaded) setBaseline(signature);
  }, [configurationLoaded, item?.id]);
  const Heading = connectorMode ? "h2" : "h1";
  const importAction = !item && (
    <Button
      variant="outline"
      disabled={busy}
      onClick={() => {
        setFormError("");
        setImportOpen(true);
      }}
    >
      {t("mcp.import")}
    </Button>
  );
  return (
    <div
      className={`extension-detail${connectorMode ? " connector-custom-editor" : ""}`}
    >
      {connectorMode && (
        <SettingsLeaveGuard
          dirty={
            configurationLoaded && !endpointReadOnly && signature !== baseline
          }
          busy={busy || authorizing}
        />
      )}
      {!connectorMode && (
        <Button variant="quiet" className="extension-back" onClick={onBack}>
          <ArrowLeft size={16} />
          {t("extensions.back")}
        </Button>
      )}
      {!connectorMode && <ExtensionIcon kind="mcp" large />}
      <header className="extension-detail-heading">
        {connectorMode && <ConnectorIcon large />}
        <div>
          <Heading>
            {item?.name ??
              (connectorMode
                ? zh
                  ? "添加自定义连接器"
                  : "Add custom connector"
                : t("extensions.addMcp"))}
          </Heading>
          {!connectorMode && <p>{t("extensions.mcpScope")}</p>}
        </div>
        {connectorMode && importAction}
        {item && (
          <Switch
            checked={item.enabled ?? false}
            disabled={busy}
            label={item.name}
            onCheckedChange={(enabled) =>
              void perform(() =>
                enabled
                  ? services.mcp.connect(item.id, scope)
                  : services.mcp.disconnect(item.id, scope),
              )
            }
          />
        )}
      </header>
      {item && scope.projectId !== null && (
        <Button
          variant="quiet"
          disabled={busy || item.projectOverride == null}
          onClick={() =>
            void perform(() => services.mcp.setEnabled(item.id, null, scope))
          }
        >
          {t("plugins.inherit")}
        </Button>
      )}
      {!connectorMode && importAction}
      {item && (item.enabled || item.state !== "connected") && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            void perform(() =>
              item.enabled
                ? services.mcp.testConnection(item.id, scope)
                : services.mcp.connect(item.id, scope),
            )
          }
        >
          {t(item.enabled ? "mcp.testConnection" : "mcp.retry")}
        </Button>
      )}
      {item?.oauth && (
        <div className="extension-auth-actions">
          {authorizing ? (
            <Button
              variant="outline"
              onClick={() =>
                void services.mcp
                  .cancelLogin(item.id)
                  .catch(() => setFormError(t("mcp.oauthError")))
              }
            >
              {t("mcp.cancelLogin")}
            </Button>
          ) : (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setLoginBusy(true);
                void perform(async () => {
                  setFormError("");
                  try {
                    await services.mcp.login(item.id, scope);
                  } catch {
                    setFormError(t("mcp.oauthError"));
                  } finally {
                    setLoginBusy(false);
                  }
                });
              }}
            >
              {t(
                item.authState === "signed-in" ? "mcp.loginAgain" : "mcp.login",
              )}
            </Button>
          )}
          {item.authState === "signed-in" && (
            <Button
              variant="quiet"
              disabled={busy || authorizing}
              onClick={() =>
                void perform(async () => {
                  try {
                    await services.mcp.logout(item.id);
                  } catch {
                    setFormError(t("mcp.oauthError"));
                  }
                })
              }
            >
              {t("mcp.logout")}
            </Button>
          )}
        </div>
      )}
      {!importOpen && formError && (
        <DialogNotice tone="error">{formError}</DialogNotice>
      )}
      {connectorMode && endpointReadOnly && !readOnlyConfiguration && (
        <DialogNotice>
          {zh
            ? "连接配置由所有工作区共享。切换管理范围到“所有工作区”后可编辑；当前范围可单独调整启用状态。"
            : "Connection settings are shared. Select All workspaces to edit them; availability can be changed for the current scope."}
        </DialogNotice>
      )}
      <Form
        className={connectorMode ? "connector-custom-form" : "extension-form"}
        columns={connectorMode ? 2 : 1}
        onSubmit={(event) => {
          event.preventDefault();
          if (!configurationLoaded || endpointReadOnly) return;
          void perform(async () => {
            setFormError("");
            try {
              await services.mcp.save({
                name,
                transport,
                ...(transport === "stdio"
                  ? {
                      command,
                      args: JSON.parse(args),
                      env: JSON.parse(env),
                      ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
                    }
                  : {
                      url,
                      headers: JSON.parse(headers),
                      ...(oauthEnabled
                        ? {
                            oauth: {
                              ...(clientId.trim()
                                ? { clientId: clientId.trim() }
                                : {}),
                              ...(scopes.trim()
                                ? { scopes: scopes.trim().split(/\s+/) }
                                : {}),
                              ...(callbackPort
                                ? { callbackPort: Number(callbackPort) }
                                : {}),
                            },
                          }
                        : {}),
                    }),
                startupTimeoutMs: Number(startup),
                toolTimeoutMs: Number(timeout),
                ...(item ? { id: item.id } : {}),
              });
              onBack();
            } catch {
              setFormError(t("mcp.saveError"));
            }
          });
        }}
      >
        <FormItem label={t("mcp.name")}>
          <Input
            label={t("mcp.name")}
            hideLabel
            required
            disabled={endpointReadOnly || busy || !configurationLoaded}
            value={name}
            maxLength={80}
            onChange={setName}
          />
        </FormItem>
        <FormItem label={t("mcp.transport")}>
          <Select
            label={t("mcp.transport")}
            value={transport}
            onValueChange={(value) =>
              setTransport(value as "http" | "stdio" | "sse")
            }
            disabled={endpointReadOnly || busy || !configurationLoaded}
            options={[
              { value: "http", label: "Streamable HTTP" },
              { value: "stdio", label: "stdio" },
              { value: "sse", label: "SSE" },
            ]}
          />
        </FormItem>
        {transport !== "stdio" ? (
          <>
            <FormItem label="URL" span="full">
              <Input
                label="URL"
                hideLabel
                required
                type="url"
                disabled={endpointReadOnly || busy || !configurationLoaded}
                value={url}
                onChange={setUrl}
                placeholder="https://example.com/mcp"
              />
            </FormItem>
            <FormItem label="OAuth">
              <Switch
                label="OAuth"
                checked={oauthEnabled}
                onCheckedChange={setOauthEnabled}
                disabled={endpointReadOnly || busy || !configurationLoaded}
              />
            </FormItem>
            {oauthEnabled && (
              <>
                <FormItem label={t("mcp.oauthClient")}>
                  <Input
                    label={t("mcp.oauthClient")}
                    hideLabel
                    value={clientId}
                    onChange={setClientId}
                    disabled={endpointReadOnly || busy || !configurationLoaded}
                  />
                </FormItem>
                <FormItem label={t("mcp.oauthScopes")}>
                  <Input
                    label={t("mcp.oauthScopes")}
                    hideLabel
                    value={scopes}
                    onChange={setScopes}
                    disabled={endpointReadOnly || busy || !configurationLoaded}
                  />
                </FormItem>
                <FormItem label={t("mcp.oauthPort")}>
                  <Input
                    label={t("mcp.oauthPort")}
                    hideLabel
                    type="number"
                    min={1}
                    max={65535}
                    step={1}
                    value={callbackPort}
                    onChange={setCallbackPort}
                    disabled={endpointReadOnly || busy || !configurationLoaded}
                  />
                </FormItem>
              </>
            )}
            <FormItem label={t("mcp.headers")} span="full">
              <Textarea
                label={t("mcp.headers")}
                hideLabel
                rows={3}
                value={headers}
                disabled={endpointReadOnly || busy || !configurationLoaded}
                onChange={(event) => setHeaders(event.target.value)}
              />
            </FormItem>
          </>
        ) : (
          <>
            <FormItem label={t("mcp.command")} span="full">
              <Input
                label={t("mcp.command")}
                hideLabel
                required
                value={command}
                disabled={endpointReadOnly || busy || !configurationLoaded}
                onChange={setCommand}
              />
            </FormItem>
            <FormItem label={t("mcp.args")} span="full">
              <Textarea
                label={t("mcp.args")}
                hideLabel
                rows={2}
                value={args}
                disabled={endpointReadOnly || busy || !configurationLoaded}
                onChange={(event) => setArgs(event.target.value)}
              />
            </FormItem>
            <FormItem label={t("mcp.env")} span="full">
              <Textarea
                label={t("mcp.env")}
                hideLabel
                rows={3}
                value={env}
                disabled={endpointReadOnly || busy || !configurationLoaded}
                onChange={(event) => setEnv(event.target.value)}
              />
            </FormItem>
            <FormItem label={t("mcp.cwd")} span="full">
              <Input
                label={t("mcp.cwd")}
                hideLabel
                value={cwd}
                disabled={endpointReadOnly || busy || !configurationLoaded}
                onChange={setCwd}
              />
            </FormItem>
          </>
        )}
        <SettingsDisclosure
          defaultOpen={!connectorMode}
          title={zh ? "超时设置" : "Timeouts"}
        >
          <FormItem label={t("mcp.startup")}>
            <Input
              label={t("mcp.startup")}
              hideLabel
              type="number"
              required
              min={1}
              max={2147483647}
              step={1}
              value={startup}
              disabled={endpointReadOnly || busy || !configurationLoaded}
              onChange={setStartup}
            />
          </FormItem>
          <FormItem label={t("mcp.timeout")}>
            <Input
              label={t("mcp.timeout")}
              hideLabel
              type="number"
              required
              min={1}
              max={2147483647}
              step={1}
              value={timeout}
              disabled={endpointReadOnly || busy || !configurationLoaded}
              onChange={setTimeoutValue}
            />
          </FormItem>
        </SettingsDisclosure>
        <Button
          type="submit"
          variant="primary"
          disabled={busy || endpointReadOnly || !configurationLoaded}
        >
          {t("mcp.save")}
        </Button>
      </Form>
      <Dialog
        open={importOpen}
        onOpenChange={setImportOpen}
        title={t("mcp.import")}
        footer={
          <>
            <Button
              variant="quiet"
              disabled={busy}
              onClick={() => setImportOpen(false)}
            >
              {t("settings.cancel")}
            </Button>
            <Button
              disabled={busy || !source.trim()}
              onClick={() =>
                void perform(async () => {
                  setFormError("");
                  try {
                    await services.mcp.importConfigs(
                      await services.mcp.parseSource(source),
                    );
                    setImportOpen(false);
                    onBack();
                  } catch {
                    setFormError(t("mcp.importError"));
                  }
                })
              }
            >
              {t("mcp.import")}
            </Button>
          </>
        }
      >
        <Textarea
          label="JSON"
          rows={10}
          value={source}
          disabled={busy}
          onChange={(event) => setSource(event.target.value)}
        />
        {formError && <DialogNotice tone="error">{formError}</DialogNotice>}
      </Dialog>
      {item && (
        <>
          {!connectorMode && (
            <section>
              <h2>
                TOOL <small>{item.tools.length}</small>
              </h2>
              {item.tools.map((tool) => (
                <div className="capability-row" key={tool}>
                  <Wrench size={17} />
                  <strong>{tool}</strong>
                </div>
              ))}
              {!item.tools.length && (
                <p className="extension-empty">
                  {t("extensions.connectTools")}
                </p>
              )}
            </section>
          )}
          <ToolOverrides
            owner={item.toolProvider?.owner ?? item.id}
            {...(item.toolProvider
              ? { toolIds: item.toolProvider.toolIds }
              : {})}
            scope={scope}
            disabled={busy || !item.enabled || item.state !== "connected"}
            {...(connectorMode
              ? {
                  fallbackTools: item.tools,
                  revision: item.state + item.tools.join("|"),
                }
              : {})}
          />
          {item.error && (
            <DialogNotice tone="error">{t("mcp.connectionError")}</DialogNotice>
          )}
          <Button
            disabled={busy}
            variant="outline"
            className="extension-danger"
            onClick={() => setRemoveOpen(true)}
          >
            {t("plugins.remove")}
          </Button>
          <Dialog
            open={removeOpen}
            onOpenChange={setRemoveOpen}
            title={t("extensions.removeMcp")}
            footer={
              <>
                <Button variant="quiet" onClick={() => setRemoveOpen(false)}>
                  {t("settings.cancel")}
                </Button>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await services.mcp.remove(item.id);
                      setRemoveOpen(false);
                      onBack();
                    })
                  }
                >
                  {t("plugins.remove")}
                </Button>
              </>
            }
          >
            <p>{item.name}</p>
          </Dialog>
        </>
      )}
    </div>
  );
}
