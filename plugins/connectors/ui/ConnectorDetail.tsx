import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type ConfigurationScope,
  type ConnectorCatalogEntry,
  type ConnectorInstance,
} from "@yomni/contracts";
import { Button, Input, Switch } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Form, FormItem, SettingsLeaveGuard } from "@yomni/ui/settings";
import {
  ArrowUpRight,
  KeyRound,
  Lock,
  ShieldCheck,
  Trash2,
  Wrench,
} from "@yomni/ui/icons";
import { ToolOverrides } from "./ToolOverrides";
import { ConnectorIcon } from "./ConnectorIcon";
import { ConnectorStatus } from "./ConnectorStatus";

export function ConnectorDetail({
  definition,
  instance,
  displayName,
  scope,
  busy,
  perform,
  onBack,
  onCreated,
}: {
  definition?: ConnectorCatalogEntry | undefined;
  instance?: ConnectorInstance | undefined;
  displayName?: string | undefined;
  scope: ConfigurationScope;
  busy: boolean;
  perform(action: () => Promise<void>): Promise<void>;
  onBack(): void;
  onCreated(id: string): void;
}) {
  const services = useApplicationServices();
  const { i18n, t } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const entry = definition
    ? localizeMetadata(definition, i18n.language)
    : undefined;
  const [name, setName] = useState(instance?.name ?? entry?.name ?? "");
  const [values, setValues] = useState<Record<string, string>>({
    ...instance?.fieldValues,
  });
  const [remove, setRemove] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [authError, setAuthError] = useState(false);
  const native = instance?.connectionType === "native";
  const unavailable =
    instance?.state === "unavailable" || entry?.available === false;
  const oauth =
    entry?.connection.type === "mcp" && !!entry.connection.config.oauth;
  const authorizing = loginBusy || instance?.authState === "authorizing";
  const fields = entry?.fields ?? [];
  const signature = (nextName: string, nextValues: Record<string, string>) =>
    JSON.stringify([
      nextName,
      Object.entries(nextValues).sort(([a], [b]) => a.localeCompare(b)),
    ]);
  const [baseline, setBaseline] = useState(() => signature(name, values));
  const guideTitle = native
    ? zh
      ? "由插件提供"
      : "Provided by a plugin"
    : oauth
      ? zh
        ? "安全授权连接"
        : "Secure account authorization"
      : fields.length
        ? zh
          ? "使用访问凭据"
          : "Connect with credentials"
        : zh
          ? "直接连接服务"
          : "Connect directly";

  return (
    <div className="connector-detail">
      <SettingsLeaveGuard
        dirty={!native && signature(name, values) !== baseline}
        busy={busy || authorizing}
      />
      <header className="connector-detail-hero">
        <ConnectorIcon
          definitionId={definition?.id ?? instance?.definitionId}
          icon={entry?.icon ?? instance?.icon}
          large
        />
        <div className="connector-heading-copy">
          <h2>
            {native
              ? (entry?.name ?? instance?.name)
              : (displayName ?? instance?.name ?? entry?.name)}
          </h2>
          <p>{entry?.description ?? instance?.description}</p>
          <div className="connector-hero-meta">
            <span>
              {entry?.source.kind === "plugin"
                ? entry.source.name
                : (entry?.name ?? (zh ? "连接器" : "Connector"))}
            </span>
            {instance && <ConnectorStatus instance={instance} zh={zh} />}
          </div>
        </div>
        {instance && (
          <div className="connector-enable">
            <span>{zh ? "启用连接" : "Enable connection"}</span>
            <Switch
              label={instance.name}
              checked={instance.enabled}
              disabled={busy || unavailable}
              onCheckedChange={(enabled) =>
                void perform(() =>
                  services.connectors.setEnabled(instance.id, enabled, scope),
                )
              }
            />
          </div>
        )}
      </header>
      {unavailable && (
        <DialogNotice>
          {zh
            ? "来源插件尚未启用或已经移除。启用并授权插件后可继续使用。"
            : "The source plugin is disabled or missing. Enable and approve it to use this connector."}
        </DialogNotice>
      )}
      {instance?.state === "error" && (
        <DialogNotice tone="error">
          {zh
            ? "连接失败，请检查网络、凭据或本机命令后重试。"
            : "Connection failed. Check the network, credentials or local command and retry."}
        </DialogNotice>
      )}
      {authError && (
        <DialogNotice tone="error">
          {zh
            ? "授权操作失败，请重试。"
            : "Authorization failed. Please retry."}
        </DialogNotice>
      )}

      <div className="connector-detail-layout">
        <div className="connector-detail-main">
          {!native && definition && (
            <section className="connector-panel">
              <header className="connector-panel-heading">
                <h3>{zh ? "连接设置" : "Connection settings"}</h3>
                <p>
                  {zh
                    ? "为这个账号设置名称与接入凭据。"
                    : "Set the name and credentials for this account."}
                </p>
              </header>
              <Form
                className="connector-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void perform(async () => {
                    const submitted = Object.fromEntries(
                      Object.entries(values).filter(([, value]) =>
                        value.trim(),
                      ),
                    );
                    if (instance) {
                      const cleared = Object.fromEntries(
                        fields
                          .filter(
                            (field) =>
                              !field.secret &&
                              instance.configuredFields.includes(field.id) &&
                              values[field.id] !== undefined &&
                              !values[field.id]!.trim(),
                          )
                          .map((field) => [field.id, null]),
                      );
                      await services.connectors.update({
                        id: instance.id,
                        name,
                        values: { ...submitted, ...cleared },
                      });
                      const nextValues = Object.fromEntries(
                        Object.entries(values).filter(
                          ([id]) =>
                            !fields.find((field) => field.id === id)?.secret,
                        ),
                      );
                      setValues(nextValues);
                      setBaseline(signature(name, nextValues));
                    } else {
                      const id = await services.connectors.create({
                        definitionId: definition.id,
                        name,
                        values: submitted,
                      });
                      onCreated(id);
                    }
                  });
                }}
              >
                <FormItem
                  label={zh ? "连接名称" : "Connection name"}
                  description={
                    zh
                      ? "用于区分不同账号，例如工作空间或个人账号。"
                      : "Distinguish a workspace, team or personal account."
                  }
                >
                  <Input
                    label={zh ? "连接名称" : "Connection name"}
                    hideLabel
                    required
                    maxLength={200}
                    value={name}
                    onChange={setName}
                    disabled={busy}
                  />
                </FormItem>
                {fields.map((raw) => {
                  const field = localizeMetadata(raw, i18n.language);
                  const stored = instance?.configuredFields.includes(field.id);
                  return (
                    <FormItem
                      key={field.id}
                      label={field.title}
                      {...(field.description
                        ? { description: field.description }
                        : {})}
                    >
                      <Input
                        label={field.title}
                        hideLabel
                        type={field.secret ? "password" : "text"}
                        autoComplete="off"
                        required={!!field.required && !stored}
                        value={values[field.id] ?? ""}
                        onChange={(value) =>
                          setValues((previous) => ({
                            ...previous,
                            [field.id]: value,
                          }))
                        }
                        disabled={busy}
                        placeholder={
                          stored && field.secret
                            ? zh
                              ? "已保存，留空保持原值"
                              : "Saved; leave blank to keep"
                            : ""
                        }
                      />
                    </FormItem>
                  );
                })}
                {fields.some((field) => field.secret) && (
                  <p className="connector-secret-note">
                    <Lock size={14} />
                    {zh
                      ? "凭据加密保存在此设备，仅用于连接服务。"
                      : "Credentials are encrypted on this device and used only to connect."}
                  </p>
                )}
                <footer className="connector-form-footer">
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={busy || unavailable || !name.trim()}
                  >
                    {instance
                      ? zh
                        ? "保存"
                        : "Save"
                      : zh
                        ? "添加连接"
                        : "Add connection"}
                  </Button>
                  {!instance && oauth && (
                    <span>
                      {zh
                        ? "添加后完成浏览器授权"
                        : "Authorize in your browser after adding"}
                    </span>
                  )}
                </footer>
              </Form>
            </section>
          )}
          {instance && (
            <section className="connector-panel connector-tools-panel">
              <header className="connector-panel-heading connector-panel-heading-inline">
                <h3>
                  {zh ? "可用工具" : "Available tools"}
                  <span className="connector-count">
                    {instance.tools.length}
                  </span>
                </h3>
                <Wrench size={16} />
              </header>
              {!instance.tools.length ? (
                <div className="connector-tools-empty">
                  <Wrench size={22} />
                  <p>
                    {zh
                      ? "连接成功后，这里会显示服务提供的工具。"
                      : "Tools will appear here after you connect successfully."}
                  </p>
                </div>
              ) : (
                <>
                  <p className="connector-panel-description">
                    {native
                      ? zh
                        ? "由来源插件提供，可分别设置工具是否可用。"
                        : "Provided by the plugin. Manage each tool separately."
                      : zh
                        ? "这些工具可在当前启用范围的对话中使用。"
                        : "Use these tools in conversations within the enabled scope."}
                  </p>
                </>
              )}
              <ToolOverrides
                owner={
                  native && instance.source.kind === "plugin"
                    ? instance.source.pluginId
                    : instance.id
                }
                {...(native
                  ? { toolIds: instance.tools }
                  : { fallbackTools: instance.tools })}
                scope={scope}
                disabled={
                  busy || !instance.enabled || instance.state !== "connected"
                }
                revision={instance.state + instance.tools.join("|")}
                showHeading={false}
              />
            </section>
          )}
        </div>
        <aside className="connector-detail-aside">
          <section className="connector-guide">
            <span className="connector-guide-icon">
              {oauth ? <ShieldCheck size={22} /> : <KeyRound size={22} />}
            </span>
            <h3>{guideTitle}</h3>
            <p>
              {native
                ? zh
                  ? "连接器随来源插件提供。启用插件后，即可在当前范围使用工具。"
                  : "Enable the source plugin to use its tools within the selected scope."
                : oauth
                  ? zh
                    ? "通过浏览器登录并选择工作空间，无需手动填写访问令牌。"
                    : "Sign in through your browser and choose a workspace. No access token is needed."
                  : fields.length
                    ? zh
                      ? "从服务的开发者设置获取凭据，填写后保存并检查连接。"
                      : "Get credentials from the service's developer settings, then save and check the connection."
                    : zh
                      ? "此服务不需要访问凭据。添加连接后，即可连接并获取工具。"
                      : "No credentials are required. Add the connection, then connect to discover its tools."}
            </p>
            {entry?.docsUrl && (
              <a
                className="connector-guide-link"
                href={entry.docsUrl}
                data-open-external="true"
                target="_blank"
                rel="noreferrer"
              >
                {zh ? "查看接入说明" : "Read setup guide"}
                <ArrowUpRight size={14} />
              </a>
            )}
          </section>
          {instance && (
            <section className="connector-panel connector-lifecycle">
              <h3>{zh ? "连接管理" : "Manage connection"}</h3>
              {oauth &&
                (authorizing ? (
                  <Button
                    onClick={() =>
                      void services.connectors
                        .cancelLogin(instance.id)
                        .catch(() => setAuthError(true))
                    }
                  >
                    {zh ? "取消授权" : "Cancel sign-in"}
                  </Button>
                ) : (
                  <Button
                    variant={
                      instance.authState === "signed-in" ? "outline" : "primary"
                    }
                    disabled={busy || unavailable}
                    onClick={() => {
                      setLoginBusy(true);
                      setAuthError(false);
                      void perform(async () => {
                        try {
                          await services.connectors.login(instance.id, scope);
                        } finally {
                          setLoginBusy(false);
                        }
                      });
                    }}
                  >
                    {instance.authState === "signed-in"
                      ? zh
                        ? "重新授权"
                        : "Sign in again"
                      : zh
                        ? "登录授权"
                        : "Sign in"}
                  </Button>
                ))}
              {!native && !authorizing && (
                <Button
                  variant="outline"
                  disabled={busy || unavailable}
                  onClick={() =>
                    void perform(() =>
                      instance.enabled
                        ? services.connectors.testConnection(instance.id, scope)
                        : services.connectors.connect(instance.id, scope),
                    )
                  }
                >
                  {instance.enabled
                    ? t("mcp.testConnection")
                    : zh
                      ? "连接并检查工具"
                      : "Connect and discover tools"}
                </Button>
              )}
              {instance.authState === "signed-in" && (
                <Button
                  variant="quiet"
                  disabled={busy}
                  onClick={() =>
                    void perform(() => services.connectors.logout(instance.id))
                  }
                >
                  {zh ? "退出授权" : "Sign out"}
                </Button>
              )}
              {scope.projectId !== null && (
                <Button
                  variant="quiet"
                  disabled={busy || instance.projectOverride == null}
                  onClick={() =>
                    void perform(() =>
                      services.connectors.setEnabled(instance.id, null, scope),
                    )
                  }
                >
                  {zh ? "沿用全局设置" : "Use global settings"}
                </Button>
              )}
              {instance.removable && (
                <div className="connector-remove">
                  <Button
                    data-tone="danger"
                    variant="quiet"
                    disabled={busy}
                    onClick={() => setRemove(true)}
                  >
                    <Trash2 size={14} />
                    {zh ? "移除连接" : "Remove connection"}
                  </Button>
                </div>
              )}
            </section>
          )}
        </aside>
      </div>
      <Dialog
        open={remove}
        onOpenChange={setRemove}
        title={zh ? "移除连接？" : "Remove connection?"}
        description={
          zh
            ? "此账号的连接配置与已保存凭据将被删除。"
            : "This connection and its saved credentials will be deleted."
        }
        footer={
          <>
            <Button variant="quiet" onClick={() => setRemove(false)}>
              {zh ? "取消" : "Cancel"}
            </Button>
            <Button
              data-tone="danger"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await services.connectors.remove(instance!.id);
                  onBack();
                })
              }
            >
              {zh ? "移除" : "Remove"}
            </Button>
          </>
        }
      >
        <p>{instance?.name}</p>
      </Dialog>
    </div>
  );
}
