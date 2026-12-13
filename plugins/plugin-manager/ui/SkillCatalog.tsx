import type { SkillView } from "@yomni/contracts/skills";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Switch } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { CatalogBrowser, type CatalogFilters } from "./CatalogBrowser";
import { CatalogEmblem } from "./MarketCover";
import { CatalogIcon } from "@yomni/ui/collection";
import { ExtensionDetailHeader } from "@yomni/ui/extension-presentation";
import { ExtensionIcon } from "./ExtensionVisuals";
import { skillOperationMessage, type SkillLibrary } from "./useSkillLibrary";

function SkillMonogram({ name }: { name: string }) {
  const initials = name
    .split(/[\s_-]+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
  return initials ? (
    <span className="catalog-monogram">{initials}</span>
  ) : (
    <ExtensionIcon kind="skill" bare />
  );
}

function RemoteSkillPreview({
  item,
  client,
  zh,
}: {
  item: SkillView;
  client: SkillLibrary["client"];
  zh: boolean;
}) {
  const { t } = useTranslation();
  const [body, setBody] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  const load = () => {
    const controller = new AbortController();
    pending.current = controller;
    setError(undefined);
    setLoading(true);
    void client
      .previewInstructions(item.id, item.revision, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setBody(value);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
  };
  if (item.unavailableReason)
    return <DialogNotice>{t("skills.dynamicContent")}</DialogNotice>;
  return (
    <div className="skill-remote-preview">
      {body === undefined && (
        <Button disabled={loading || !item.enabled} onClick={load}>
          {t("skills.previewInstructions")}
        </Button>
      )}
      {body !== undefined && <pre tabIndex={0}>{body}</pre>}
      {error !== undefined && (
        <DialogNotice tone="error">
          {skillOperationMessage(error, zh)}
        </DialogNotice>
      )}
    </div>
  );
}

export function SkillCatalog({
  library,
  filters,
  toolbar,
  selected,
  onSelect,
}: {
  library: SkillLibrary;
  filters: CatalogFilters;
  toolbar: React.ReactNode;
  selected: string | undefined;
  onSelect(id: string | undefined): void;
}) {
  const { i18n, t } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const { skills, busy, loading, error, perform, client } = library;
  const detail = skills.find((item) => item.id === selected);
  const toggle = (item: SkillView) =>
    void perform(() => client.setEnabled([item.id], !item.scopeEnabled));
  const status = (item: SkillView) =>
    item.unavailableReason
      ? t("skills.dynamicContent")
      : item.shadowed
        ? zh
          ? "已被同名技能覆盖"
          : "Overridden by another skill"
        : item.enabled
          ? zh
            ? "已启用"
            : "Enabled"
          : zh
            ? "已停用"
            : "Disabled";
  const entries = skills.map((item) => ({
    item,
    id: item.id,
    name: item.name,
    group: status(item),
    searchable: [
      item.name,
      item.description,
      item.invocationId,
      item.remoteSource?.name,
    ]
      .join(" ")
      .toLowerCase(),
  }));
  return (
    <>
      {error !== undefined && (
        <DialogNotice tone="error">
          {skillOperationMessage(error, zh)}{" "}
          <Button
            size="small"
            variant="quiet"
            disabled={busy}
            onClick={() => void perform(library.refresh)}
          >
            {zh ? "重试" : "Retry"}
          </Button>
        </DialogNotice>
      )}
      {detail ? (
        <div className="yomni-extension-detail skill-library-detail">
          <ExtensionDetailHeader
            title={detail.name}
            description={detail.description}
            icon={
              <CatalogIcon
                src={detail.iconUrl}
                fallback={<ExtensionIcon kind="skill" bare />}
              />
            }
            metadata={detail.remoteSource?.name ?? status(detail)}
            onBack={() => onSelect(undefined)}
            backLabel={zh ? "返回列表" : "Back"}
            actions={
              <Button
                disabled={busy || Boolean(detail.unavailableReason)}
                onClick={() => toggle(detail)}
              >
                {detail.scopeEnabled
                  ? zh
                    ? "停用"
                    : "Disable"
                  : zh
                    ? "启用"
                    : "Enable"}
              </Button>
            }
          />
          {detail.remoteSource && (
            <RemoteSkillPreview
              key={`${detail.id}:${detail.revision}`}
              item={detail}
              client={client}
              zh={zh}
            />
          )}
        </div>
      ) : (
        <CatalogBrowser
          catalog={entries}
          toolbar={toolbar}
          filters={filters}
          allLabel={zh ? "所有状态" : "All statuses"}
          groupLabel={zh ? "技能状态" : "Skill status"}
          searchLabel={zh ? "搜索已安装的技能" : "Search installed skills"}
          placeholder={zh ? "搜索已安装的技能" : "Search installed skills"}
          loading={loading}
          empty={
            error
              ? null
              : zh
                ? "暂无技能，可在发现页下载安装。"
                : "No skills yet. Install one from Discover."
          }
          onOpen={({ id }) => onSelect(id)}
          card={({ item, group }) => {
            const icon = (
              <CatalogIcon
                src={item.iconUrl}
                fallback={<ExtensionIcon kind="skill" bare />}
              />
            );
            return {
              className: "yomni-extension-catalog-item",
              icon,
              cover: (
                <span className="market-cover">
                  <CatalogEmblem id={item.id}>
                    <CatalogIcon
                      src={item.iconUrl}
                      fallback={<SkillMonogram name={item.name} />}
                    />
                  </CatalogEmblem>
                </span>
              ),
              description: item.description,
              byline:
                item.remoteSource?.name ??
                (item.origin === "workspace"
                  ? zh
                    ? "工作区"
                    : "Workspace"
                  : item.origin === "plugin"
                    ? zh
                      ? "插件提供"
                      : "From a plugin"
                    : zh
                      ? "全局"
                      : "Global"),
              metadata: (
                <span
                  className="catalog-state"
                  data-state={item.enabled ? "enabled" : "disabled"}
                >
                  {group}
                </span>
              ),
              action: (
                <Switch
                  label={item.name}
                  checked={item.scopeEnabled}
                  disabled={busy || Boolean(item.unavailableReason)}
                  onCheckedChange={() => toggle(item)}
                />
              ),
            };
          }}
        />
      )}
    </>
  );
}
