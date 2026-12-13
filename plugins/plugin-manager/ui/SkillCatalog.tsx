import type { SkillView } from "@yomni/contracts/skills";
import { localizeMetadata } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { Button, Switch } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { CatalogBrowser, type CatalogFilters } from "./CatalogBrowser";
import {
  InstalledSkillInfo,
  SkillCover,
  SkillStatus,
  skillOrigin,
  skillStatus,
} from "./SkillPresentation";
import { ExtensionDetailHeader } from "@yomni/ui/extension-presentation";
import { skillOperationMessage, type SkillLibrary } from "./useSkillLibrary";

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
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const { skills: rawSkills, busy, loading, error, perform, client } = library;
  const skills = rawSkills.map((item) => localizeMetadata(item, i18n.language));
  const detail = skills.find((item) => item.id === selected);
  const toggle = (item: SkillView) =>
    void perform(() => client.setEnabled([item.id], !item.scopeEnabled));
  const entries = skills.map((item) => ({
    item,
    id: item.id,
    name: item.name,
    group: skillStatus(item, zh),
    searchable: [
      item.name,
      item.description,
      item.invocationId,
      skillOrigin(item, zh),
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
        <div
          className="yomni-extension-detail skill-library-detail"
          data-with-cover
        >
          <ExtensionDetailHeader
            title={detail.name}
            description={detail.description}
            icon={<SkillCover item={detail} />}
            metadata={<SkillStatus item={detail} />}
            onBack={() => onSelect(undefined)}
            backLabel={zh ? "返回技能" : "Back to skills"}
            actions={
              <Switch
                label={detail.name}
                checked={detail.scopeEnabled}
                disabled={busy || Boolean(detail.unavailableReason)}
                onCheckedChange={() => toggle(detail)}
              />
            }
          />
          <InstalledSkillInfo item={detail} client={client} />
        </div>
      ) : (
        <div className="skill-library-list">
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
            card={({ item }) => {
              const cover = <SkillCover item={item} />;
              return {
                className: "yomni-extension-catalog-item",
                icon: cover,
                cover,
                description: item.description,
                byline: skillOrigin(item, zh),
                metadata: <SkillStatus item={item} />,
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
        </div>
      )}
    </>
  );
}
