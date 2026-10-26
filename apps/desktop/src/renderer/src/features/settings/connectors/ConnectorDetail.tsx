import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type ConfigurationScope,
  type ConnectorCatalogEntry,
  type ConnectorInstance,
} from "@anypal/contracts";
import { Button, Dialog, DialogNotice, Input, Switch } from "@anypal/ui";
import { Form, FormItem } from "@anypal/ui/settings";
import { ArrowLeft } from "@anypal/ui/icons";
import { ExtensionIcon } from "../plugins/ExtensionVisuals";
import { ToolOverrides } from "../plugins/ToolOverrides";

export function ConnectorDetail({
  definition,
  instance,
  scope,
  busy,
  perform,
  onBack,
  onCreated,
}: {
  definition?: ConnectorCatalogEntry | undefined;
  instance?: ConnectorInstance | undefined;
  scope: ConfigurationScope;
  busy: boolean;
  perform(action: () => Promise<void>): Promise<void>;
  onBack(): void;
  onCreated(id: string): void;
}) {
  const { i18n } = useTranslation();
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
  return (
    <div className="extension-detail connector-detail">
      <Button variant="quiet" onClick={onBack}>
        <ArrowLeft size={16} />
        {zh ? "返回连接器" : "Back to connectors"}
      </Button>
      <header className="extension-detail-heading">
        <ExtensionIcon kind="mcp" icon={entry?.icon ?? instance?.icon} large />
        <div className="connector-heading-copy">
          <h2>{instance?.name ?? entry?.name}</h2>
          <p>{entry?.description ?? instance?.description}</p>
        </div>
        {instance && (
          <Switch
            label={instance.name}
            checked={instance.enabled}
            disabled={busy || unavailable}
            onCheckedChange={(enabled) =>
              void perform(() =>
                window.pal.connectors.setEnabled(instance.id, enabled, scope),
              )
            }
          />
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
      {instance && scope.projectId !== null && (
        <Button
          variant="quiet"
          disabled={busy || instance.projectOverride == null}
          onClick={() =>
            void perform(() =>
              window.pal.connectors.setEnabled(instance.id, null, scope),
            )
          }
        >
          {zh ? "沿用全局设置" : "Use global settings"}
        </Button>
      )}
      {entry?.docsUrl && (
        <a href={entry.docsUrl} target="_blank" rel="noreferrer">
          {zh ? "接入说明" : "Setup guide"}
        </a>
      )}
      {authError && (
        <DialogNotice tone="error">
          {zh
            ? "授权操作失败，请重试。"
            : "Authorization failed. Please retry."}
        </DialogNotice>
      )}
      {!native && definition && (
        <Form
          className="extension-form"
          onSubmit={(event) => {
            event.preventDefault();
            void perform(async () => {
              const fields = Object.fromEntries(
                Object.entries(values).filter(([, value]) => value.trim()),
              );
              if (instance)
                await window.pal.connectors.update({
                  id: instance.id,
                  name,
                  values: fields,
                });
              else {
                const id = await window.pal.connectors.create({
                  definitionId: definition.id,
                  name,
                  values: fields,
                });
                onCreated(id);
              }
            });
          }}
        >
          <FormItem label={zh ? "连接名称" : "Connection name"}>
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
          {(entry?.fields ?? []).map((raw) => {
            const field = localizeMetadata(raw, i18n.language);
            const stored = instance?.configuredFields.includes(field.id);
            return (
              <FormItem key={field.id} label={field.title}>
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
        </Form>
      )}
      {!instance && oauth && (
        <DialogNotice>
          {zh
            ? "添加连接后，点击“登录授权”完成账号连接。"
            : "After adding the connection, sign in to authorize your account."}
        </DialogNotice>
      )}
      {instance && (
        <>
          <div className="connector-actions">
            {oauth &&
              (authorizing ? (
                <Button
                  onClick={() =>
                    void window.pal.connectors
                      .cancelLogin(instance.id)
                      .catch(() => setAuthError(true))
                  }
                >
                  {zh ? "取消授权" : "Cancel sign-in"}
                </Button>
              ) : (
                <Button
                  disabled={busy || unavailable}
                  onClick={() => {
                    setLoginBusy(true);
                    setAuthError(false);
                    void perform(async () => {
                      try {
                        await window.pal.connectors.login(instance.id, scope);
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
                    window.pal.connectors.connect(instance.id, scope),
                  )
                }
              >
                {zh ? "连接并检查工具" : "Connect and discover tools"}
              </Button>
            )}
            {instance.authState === "signed-in" && (
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() =>
                  void perform(() => window.pal.connectors.logout(instance.id))
                }
              >
                {zh ? "退出授权" : "Sign out"}
              </Button>
            )}
            {instance.removable && (
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => setRemove(true)}
              >
                {zh ? "移除连接" : "Remove connection"}
              </Button>
            )}
          </div>
          <section className="connector-tools">
            <h3>
              {zh ? "可用工具" : "Available tools"} ({instance.tools.length})
            </h3>
            {native ? (
              <p>
                {zh
                  ? "由来源插件提供，按下方工具设置管理。"
                  : "Provided by the source plugin. Manage individual tools below."}
              </p>
            ) : instance.tools.length ? (
              <ul>
                {instance.tools.map((tool) => (
                  <li key={tool}>{tool}</li>
                ))}
              </ul>
            ) : (
              <p>
                {zh
                  ? "连接成功后显示此服务提供的工具。"
                  : "Tools appear after the connection succeeds."}
              </p>
            )}
          </section>
          <ToolOverrides
            owner={
              native && instance.source.kind === "plugin"
                ? instance.source.pluginId
                : instance.id
            }
            {...(native ? { toolIds: instance.tools } : {})}
            scope={scope}
            disabled={
              busy || !instance.enabled || instance.state !== "connected"
            }
          />
        </>
      )}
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
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await window.pal.connectors.remove(instance!.id);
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
