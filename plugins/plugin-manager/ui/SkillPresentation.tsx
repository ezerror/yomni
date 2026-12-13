import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SkillView, SkillMarketEntry } from "@yomni/contracts/skills";
import { Button } from "@yomni/ui/primitives";
import { CatalogIcon } from "@yomni/ui/collection";
import { DialogNotice } from "@yomni/ui/dialog";
import { FileText } from "@yomni/ui/icons";
import { CatalogEmblem, CatalogMonogram } from "./MarketCover";
import { skillOperationMessage, type SkillLibrary } from "./useSkillLibrary";
import "./skill-presentation.css";

const MarkdownView = lazy(() =>
  import("@yomni/ui/markdown").then(({ MarkdownView }) => ({
    default: MarkdownView,
  })),
);

export function SkillCover({ item }: { item: SkillView | SkillMarketEntry }) {
  // Use the upstream source so the same design survives installation.
  const identity =
    "source" in item ? item.source : item.installSource || item.id;
  return (
    <span className="market-cover skill-cover" aria-hidden="true">
      <CatalogEmblem id={identity}>
        <CatalogIcon
          src={item.iconUrl}
          fallback={
            <CatalogMonogram
              name={item.name}
              fallback={<FileText size={24} />}
            />
          }
        />
      </CatalogEmblem>
    </span>
  );
}

export function skillOrigin(item: SkillView, zh: boolean) {
  if (item.remoteSource) return item.remoteSource.name;
  if (item.origin === "plugin") return zh ? "插件提供" : "Plugin";
  if (item.origin === "workspace") return zh ? "工作区" : "Workspace";
  if (item.origin === "global") return zh ? "全局" : "Global";
  // Installation sources may be private paths. Show only recognizable public names.
  const repository = item.installSource?.match(
    /^([\w.-]+\/[\w.-]+)@[\w.-]+$/,
  )?.[1];
  if (repository) return repository;
  if (item.installSource?.startsWith("https://api.skillhub.cn/"))
    return "SkillHub";
  return zh ? "已导入" : "Imported";
}

export function skillStatus(item: SkillView, zh: boolean) {
  if (item.unavailableReason) return zh ? "不可用" : "Unavailable";
  if (item.shadowed) return zh ? "已被覆盖" : "Overridden";
  if (item.enabled) return zh ? "已启用" : "Enabled";
  return zh ? "已停用" : "Disabled";
}

export function SkillStatus({ item }: { item: SkillView }) {
  const { i18n } = useTranslation();
  return (
    <span
      className="catalog-state"
      data-state={item.enabled ? "enabled" : "disabled"}
    >
      {skillStatus(item, i18n.language.startsWith("zh"))}
    </span>
  );
}

export function SkillInstructions({
  item,
  client,
}: {
  item: SkillView;
  client: SkillLibrary["client"];
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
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
  const wait = zh ? "正在加载…" : "Loading…";
  return (
    <div className="skill-instructions">
      <div className="skill-instructions-heading">
        <FileText size={15} />
        <strong>{zh ? "技能正文" : "Instructions"}</strong>
        {item.enabled && (
          <Button
            disabled={loading}
            size="small"
            variant="outline"
            onClick={body === undefined ? load : () => setBody(undefined)}
          >
            {loading
              ? wait
              : body !== undefined
                ? zh
                  ? "收起"
                  : "Collapse"
                : error !== undefined
                  ? zh
                    ? "重试"
                    : "Retry"
                  : t("skills.previewInstructions")}
          </Button>
        )}
      </div>
      {item.unavailableReason ? (
        <DialogNotice>{t("skills.dynamicContent")}</DialogNotice>
      ) : item.shadowed ? (
        <p>
          {zh
            ? "另一来源的同名技能优先生效，当前版本无法加载。"
            : "A higher-priority source overrides this skill. This version cannot be loaded."}
        </p>
      ) : !item.enabled ? (
        <p>
          {zh
            ? "启用此技能后可预览正文。"
            : "Enable this skill to preview its instructions."}
        </p>
      ) : (
        body !== undefined && (
          <div className="skill-instructions-body markdown" tabIndex={0}>
            <Suspense fallback={<span role="status">{wait}</span>}>
              {body.trim() ? (
                <MarkdownView
                  components={{
                    img: ({ alt }) => (alt ? <span>{alt}</span> : null),
                    a: ({ children }) => <span>{children}</span>,
                  }}
                >
                  {body}
                </MarkdownView>
              ) : zh ? (
                "暂无正文"
              ) : (
                "No instructions"
              )}
            </Suspense>
          </div>
        )
      )}
      {error !== undefined && (
        <DialogNotice tone="error">
          {skillOperationMessage(error, zh)}
        </DialogNotice>
      )}
    </div>
  );
}

export function InstalledSkillInfo({
  item,
  client,
}: {
  item: SkillView;
  client: SkillLibrary["client"];
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const scopes = zh
    ? {
        global: "全局",
        project: "项目",
        overlay: "当前会话",
        default: "默认设置",
      }
    : {
        global: "Global",
        project: "Project",
        overlay: "This conversation",
        default: "Default",
      };
  return (
    <>
      <dl className="skill-facts">
        <div>
          <dt>{zh ? "技能来源" : "Source"}</dt>
          <dd>{skillOrigin(item, zh)}</dd>
        </div>
        <div>
          <dt>{zh ? "设置来源" : "Preference scope"}</dt>
          <dd>{scopes[item.scopeSource]}</dd>
        </div>
        {!!item.allowedTools?.length && (
          <div>
            <dt>{zh ? "声明的工具" : "Declared tools"}</dt>
            <dd>{item.allowedTools.join(zh ? "、" : ", ")}</dd>
          </div>
        )}
      </dl>
      <SkillInstructions
        key={JSON.stringify([item.id, item.revision, item.enabled])}
        item={item}
        client={client}
      />
    </>
  );
}
