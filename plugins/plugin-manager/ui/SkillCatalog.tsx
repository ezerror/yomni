import type { SkillView } from "@yomni/contracts/skills";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { CatalogIcon } from "@yomni/ui/collection";
import {
  ExtensionCatalogItem,
  ExtensionCatalogList,
  ExtensionDetailHeader,
} from "@yomni/ui/extension-presentation";
import { ExtensionIcon } from "./ExtensionVisuals";
import { skillOperationMessage, type SkillLibrary } from "./useSkillLibrary";

export function SkillCatalog({
  library,
  query,
  selected,
  onSelect,
}: {
  library: SkillLibrary;
  query: string;
  selected: string | undefined;
  onSelect(id: string | undefined): void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const { skills, busy, loading, error, perform, client } = library;
  const detail = skills.find((item) => item.id === selected);
  const toggle = (item: SkillView) =>
    void perform(() => client.setEnabled([item.id], !item.scopeEnabled));
  const status = (item: SkillView) =>
    item.shadowed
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
  const filtered = skills.filter((item) =>
    `${item.name} ${item.description} ${item.invocationId}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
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
            metadata={status(detail)}
            onBack={() => onSelect(undefined)}
            backLabel={zh ? "返回列表" : "Back"}
            actions={
              <Button disabled={busy} onClick={() => toggle(detail)}>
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
        </div>
      ) : (
        <>
          {loading && (
            <div role="status">{zh ? "正在加载技能…" : "Loading skills…"}</div>
          )}
          <ExtensionCatalogList className="extension-list skill-library-list">
            {filtered.map((item) => (
              <ExtensionCatalogItem
                key={item.id}
                title={item.name}
                description={item.description}
                icon={
                  <CatalogIcon
                    src={item.iconUrl}
                    fallback={<ExtensionIcon kind="skill" bare />}
                  />
                }
                iconBare
                metadata={
                  item.origin === "workspace"
                    ? zh
                      ? "工作区"
                      : "Workspace"
                    : item.origin === "plugin"
                      ? zh
                        ? "插件提供"
                        : "From a plugin"
                      : zh
                        ? "全局"
                        : "Global"
                }
                status={status(item)}
                enabled={item.scopeEnabled}
                disabled={busy}
                onEnabledChange={() => toggle(item)}
                onOpen={() => onSelect(item.id)}
              />
            ))}
          </ExtensionCatalogList>
          {!loading && !error && !filtered.length && (
            <DialogNotice>
              {query
                ? zh
                  ? "没有匹配的技能，请调整搜索。"
                  : "No matching skills. Adjust the search."
                : zh
                  ? "暂无技能，可在发现页下载安装。"
                  : "No skills yet. Install one from Discover."}
            </DialogNotice>
          )}
        </>
      )}
    </>
  );
}
