import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type {
  SkillMarketEntry,
  SkillMarketSnapshot,
} from "@yomni/contracts/skills";
import { localizeMetadata } from "@yomni/contracts";
import { Button, Input } from "@yomni/ui/primitives";
import { CollectionToolbar, CatalogCard } from "@yomni/ui/collection";
import { CardGrid } from "@yomni/ui/card";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { ExtensionDetailHeader } from "@yomni/ui/extension-presentation";
import { SettingsPage } from "@yomni/ui/settings";
import { Tooltip } from "@yomni/ui/tooltip";
import { Download, ExternalLink, RefreshCw, Search } from "@yomni/ui/icons";
import { ExtensionIcon } from "./ExtensionVisuals";
import { skillOperationMessage, useSkillLibrary } from "./useSkillLibrary";

export function SkillMarketPage({
  filters,
  actionsHost,
  onManage,
}: {
  filters: ReactNode;
  actionsHost: HTMLDivElement | null;
  onManage(): void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const library = useSkillLibrary();
  const { client, perform, busy } = library;
  const [query, setQuery] = useState("");
  const [catalog, setCatalog] = useState<SkillMarketSnapshot>();
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<SkillMarketEntry>();
  const [installed, setInstalled] = useState<{ id: string; name: string }>();
  const [installing, setInstalling] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailure(undefined);
    // Clear the previous query immediately: results must never be installed under a different search.
    setCatalog(undefined);
    const search = query.trim().length >= 2 ? query.trim() : "";
    const timer = setTimeout(
      () => {
        void client
          .withScope({ signal: controller.signal })
          .market(search)
          .then((value) => {
            if (!controller.signal.aborted) setCatalog(value);
          })
          .catch((cause) => {
            if (!controller.signal.aborted) {
              console.warn("Skill market search failed", cause);
              setFailure(cause);
            }
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false);
          });
      },
      search ? 300 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, query, revision]);
  const existing = (entry: SkillMarketEntry) =>
    library.skills.find((item) => item.installSource === entry.source);
  const install = (entry: SkillMarketEntry) =>
    void perform(async () => {
      setInstalling(entry.id);
      try {
        const resolved = await client.resolve({ source: entry.source });
        if (resolved.plans?.length !== 1)
          throw new Error("Choose one unambiguous skill from the source");
        const plan = resolved.plans[0]!;
        const result = await client.install(plan.id, {
          activation: "disabled",
        });
        setInstalled({ id: result.skillId, name: plan.name });
      } finally {
        setInstalling(undefined);
      }
    });
  const action = (entry: SkillMarketEntry) => {
    const item = existing(entry);
    return item ? (
      <Button
        size="small"
        variant="outline"
        disabled={busy || item.scopeEnabled}
        onClick={() => void perform(() => client.setEnabled([item.id], true))}
      >
        {item.scopeEnabled
          ? zh
            ? "已安装"
            : "Installed"
          : zh
            ? "启用"
            : "Enable"}
      </Button>
    ) : (
      <Button
        size="small"
        variant="outline"
        disabled={busy || library.loading || library.error !== undefined}
        onClick={() => install(entry)}
      >
        {installing === entry.id ? (
          zh ? (
            "正在安装…"
          ) : (
            "Installing…"
          )
        ) : (
          <>
            <Download size={14} />
            {zh ? "安装" : "Install"}
          </>
        )}
      </Button>
    );
  };
  const error = library.error ?? failure;
  const entries = (catalog?.entries ?? []).filter(
    (item) =>
      query.trim().length !== 1 ||
      `${item.name} ${item.description ?? ""}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const detail = selected && localizeMetadata(selected, i18n.language);
  return (
    <SettingsPage
      className="extension-manager skill-market"
      title={zh ? "技能市场" : "Skill market"}
    >
      {actionsHost &&
        !selected &&
        createPortal(
          <Tooltip content={zh ? "刷新目录" : "Refresh catalog"}>
            <Button
              variant="quiet"
              size="icon"
              aria-label={zh ? "刷新目录" : "Refresh catalog"}
              disabled={loading || busy}
              onClick={() => {
                setRevision((value) => value + 1);
                void perform(library.refresh);
              }}
            >
              <RefreshCw size={14} />
            </Button>
          </Tooltip>,
          actionsHost,
        )}
      {error !== undefined && (
        <DialogNotice tone="error">
          {skillOperationMessage(error, zh)}{" "}
          <Button
            size="small"
            variant="quiet"
            disabled={busy}
            onClick={() => {
              setRevision((value) => value + 1);
              void perform(library.refresh);
            }}
          >
            {zh ? "重试" : "Retry"}
          </Button>
          {query && (
            <Button size="small" variant="quiet" onClick={() => setQuery("")}>
              {zh ? "浏览精选" : "Browse featured"}
            </Button>
          )}
        </DialogNotice>
      )}
      {installed && (
        <Dialog
          open
          title={zh ? "技能安装完成" : "Skill installed"}
          description={installed.name}
          children={
            zh
              ? "启用后，可在所有会话中使用此技能。"
              : "Enable this skill to make it available in all conversations."
          }
          onOpenChange={(open) => {
            if (!open && !busy) setInstalled(undefined);
          }}
          footer={
            <>
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => setInstalled(undefined)}
              >
                {zh ? "暂不开启" : "Not now"}
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await client.setEnabled([installed.id], true);
                    setInstalled(undefined);
                  })
                }
              >
                {zh ? "立即启用" : "Enable now"}
              </Button>
            </>
          }
        />
      )}
      {selected && detail ? (
        <div className="yomni-extension-detail skill-market-detail">
          <ExtensionDetailHeader
            title={detail.name}
            description={detail.description}
            icon={<ExtensionIcon kind="skill" bare />}
            onBack={() => setSelected(undefined)}
            backLabel={zh ? "返回目录" : "Back"}
            metadata={
              <a
                href={`https://github.com/${selected.repository}`}
                target="_blank"
                rel="noreferrer"
              >
                {selected.repository} <ExternalLink size={12} />
              </a>
            }
            actions={action(selected)}
          />
          <div className="skill-market-detail-actions">
            <a href={selected.url} target="_blank" rel="noreferrer">
              {zh ? "在 skills.sh 查看" : "View on skills.sh"}{" "}
              <ExternalLink size={12} />
            </a>
            {existing(selected) && (
              <Button variant="quiet" size="small" onClick={onManage}>
                {zh ? "管理已安装" : "Manage installed"}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <>
          <CollectionToolbar
            layout="inline"
            className="extension-collection-toolbar"
            filters={filters}
            search={
              <Input
                label={zh ? "搜索技能" : "Search skills"}
                hideLabel
                leftIcon={<Search size={14} />}
                placeholder={
                  zh ? "搜索技能名称或功能" : "Search skills or features"
                }
                value={query}
                onChange={setQuery}
                maxLength={200}
              />
            }
          />
          {loading && (
            <div role="status" className="skill-market-loading">
              {zh ? "正在加载技能…" : "Loading skills…"}
            </div>
          )}
          <CardGrid
            className="market-catalog-grid skill-market-grid"
            aria-busy={loading}
          >
            {entries.map((entry) => {
              const item = localizeMetadata(entry, i18n.language);
              return (
                <CatalogCard
                  key={entry.id}
                  title={item.name}
                  description={item.description}
                  icon={<ExtensionIcon kind="skill" bare />}
                  metadata={entry.repository}
                  action={action(entry)}
                  onOpen={() => setSelected(entry)}
                />
              );
            })}
          </CardGrid>
          {!loading && !error && !entries.length && (
            <DialogNotice>
              {zh
                ? "没有匹配的技能，请调整搜索或浏览精选。"
                : "No matching skills. Adjust the search or browse featured skills."}
            </DialogNotice>
          )}
        </>
      )}
    </SettingsPage>
  );
}
