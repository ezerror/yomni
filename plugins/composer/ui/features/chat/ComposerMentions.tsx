import { useComposerServices } from "../../services";
import {
  useEffect,
  useState,
  useRef,
  useImperativeHandle,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import type {
  ChatComposerProps,
  ComposerTurnAgent,
} from "@yomni/plugin-sdk/composer-ui";
import { Tooltip } from "@yomni/ui/tooltip";
import { Button, IconButton } from "@yomni/ui/primitives";
import { AtSign, Bot, X } from "@yomni/ui/icons";
import type { ComposerContextReference } from "@yomni/contracts";

export interface MentionNavigation {
  key(key: string): void;
}
export function ComposerMentions({
  projectId,
  sessionId,
  query,
  onSelect,
  describeReference,
  listTurnAgents,
  onClose,
  agentsOnly=false, navigation,
  editor,
}: {
  editor: React.RefObject<HTMLElement | null>;
  navigation: Ref<MentionNavigation>;
  projectId: string;
  sessionId?: string | undefined;
  agentsOnly?:boolean;
  query: string;
  describeReference?: ChatComposerProps["describeReference"];
  listTurnAgents?: ChatComposerProps["listTurnAgents"];
  onSelect: (item: ComposerContextReference | ComposerTurnAgent) => void;
  onClose: () => void;
}) {
  const { scopedComposer } = useComposerServices();
  const { t, i18n } = useTranslation("core");
  const [agents, setAgents] = useState<readonly ComposerTurnAgent[]>([]);
  const [agentError, setAgentError] = useState(false);
  const [agentsLoading, setAgentsLoading] = useState(!!listTurnAgents);
  const list = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const doc = popup.current?.ownerDocument;
    if (!doc) return;
    const dismiss = (event: PointerEvent) => {
      const path = event.composedPath();
      if ((popup.current && path.includes(popup.current)) ||
          (editor.current && path.includes(editor.current)) || path.some(node=>node instanceof Element && node.matches(".composer-invite"))) return;
      onClose();
    };
    doc.addEventListener("pointerdown", dismiss, true);
    return () => doc.removeEventListener("pointerdown", dismiss, true);
  }, [editor, onClose]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setAgents([]);
    setAgentsLoading(!!listTurnAgents);
    setAgentError(false);
    if (listTurnAgents)
      void listTurnAgents(signal)
        .then((result) => {
          if (!signal.aborted) setAgents(result);
        })
        .catch(() => {
          if (!signal.aborted) setAgentError(true);
        })
        .finally(() => {
          if (!signal.aborted) setAgentsLoading(false);
        });
    return () => controller.abort();
  }, [listTurnAgents]);
  const matches = listTurnAgents
    ? agents.filter(({ name }) =>
        name.toLowerCase().includes(query.toLowerCase()),
      )
    : [];
  const [items, setItems] = useState<ComposerContextReference[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(0);
  const count = items.length + matches.length;
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selected, count]);
  const [pages, setPages] = useState<Record<string, string>>({});
  const searchVersion = useRef(0);
  const paging = useRef(false);
  async function loadMore() {
    if (paging.current) return;
    paging.current = true;
    const version = searchVersion.current;
    setLoading(true);
    try {
      for (const [providerId, cursor] of Object.entries(pages)) {
        if (version !== searchVersion.current) return;
        const result = await scopedComposer(projectId, sessionId).call({
          id: providerId,
          operation: "search",
          request: { query, locale: i18n.language, cursor },
        });
        if (version !== searchVersion.current) return;
        if (!result || Array.isArray(result) || !("items" in result))
          throw new Error(t("conversation.contextUnavailable"));
        setItems((current) => [
          ...new Map(
            [
              ...current,
              ...result.items.map((item) => ({
                providerId,
                resourceId: item.id,
                title: item.title,
              })),
            ].map((item) => [
              JSON.stringify([item.providerId, item.resourceId]),
              item,
            ]),
          ).values(),
        ]);
        setPages((current) => {
          const next = { ...current };
          if (result.nextCursor && result.nextCursor !== cursor)
            next[providerId] = result.nextCursor;
          else delete next[providerId];
          return next;
        });
      }
    } catch {
      if (version === searchVersion.current)
        setError(t("conversation.contextUnavailable"));
    } finally {
      paging.current = false;
      if (version === searchVersion.current) setLoading(false);
    }
  }
  const [preview, setPreview] = useState<{
    reference: ComposerContextReference;
    text: string;
    truncated: boolean;
  } | null>(null);
  const previewVersion = useRef(0);
  const [previewLoading, setPreviewLoading] = useState(false);
  async function inspect(reference: ComposerContextReference) {
    if (describeReference?.(reference)) {
      onSelect(reference);
      return;
    }
    const version = ++previewVersion.current;
    setPreviewLoading(true);
    setError("");
    try {
      const result = await scopedComposer(projectId, sessionId).call({
        id: reference.providerId,
        operation: "resolve",
        request: {
          query: "",
          resourceId: reference.resourceId,
          locale: i18n.language,
        },
      });
      if (!result || Array.isArray(result) || !("text" in result))
        throw new Error(t("conversation.contextUnavailable"));
      if (version !== previewVersion.current) return;
      setPreview({
        reference: {
          ...reference,
          ...(result.revision ? { revision: result.revision } : {}),
        },
        text: result.text,
        truncated: result.truncated,
      });
    } catch {
      if (version === previewVersion.current)
        setError(t("conversation.contextUnavailable"));
    } finally {
      if (version === previewVersion.current) setPreviewLoading(false);
    }
  }
  useImperativeHandle(
    navigation,
    () => ({
      key(key) {
        if (!count || agentsLoading) return;
        if (key === "Enter") {
          if (preview && !preview.truncated) {
            onSelect(preview.reference);
            return;
          }
          const agent = matches[selected];
          if (agent) {
            onSelect(agent);
            return;
          }
          const item = items[selected - matches.length];
          if (item && !previewLoading) void inspect(item);
        } else {
          setPreview(null);
          previewVersion.current++;
          setPreviewLoading(false);
          setSelected(
            (value) => (value + (key === "ArrowDown" ? 1 : -1) + count) % count,
          );
        }
      },
    }),
    [
      items,
      matches,
      count,
      agentsLoading,
      selected,
      onSelect,
      describeReference,
      preview,
      previewLoading,
    ],
  );
  useEffect(() => {
    let active = true;
    searchVersion.current++;
    setPages({});
    setPreview(null);
    setPreviewLoading(false);
    previewVersion.current++;
    setLoading(true);
    setError("");
    setItems([]);
    setSelected(0);
    if(agentsOnly){setLoading(false);return;}
    const timer = setTimeout(() => {
      void (async () => {
        const providers = (
          await scopedComposer(projectId, sessionId).list()
        ).filter((item) => item.kind === "mentionProvider");
        const results = await Promise.allSettled(
          providers.map(async (provider) => {
            const result = await scopedComposer(projectId, sessionId).call({
              id: provider.id,
              operation: "search",
              request: { query, locale: i18n.language },
            });
            if (!result || Array.isArray(result) || !("items" in result))
              throw new Error(t("conversation.contextUnavailable"));
            if (active && result.nextCursor)
              setPages((current) => ({
                ...current,
                [provider.id]: result.nextCursor!,
              }));
            return result.items.map((item) => ({
              providerId: provider.id,
              resourceId: item.id,
              title: item.title,
            }));
          }),
        );
        if (!active) return;
        setItems(
          results.flatMap((result) =>
            result.status === "fulfilled" ? result.value : [],
          ),
        );
        if (results.some((result) => result.status === "rejected"))
          setError(t("conversation.contextUnavailable"));
      })()
        .catch(() => {
          if (active) setError(t("conversation.contextUnavailable"));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 180);
    return () => {
      active = false;
      searchVersion.current++;
      clearTimeout(timer);
      previewVersion.current++;
    };
  }, [projectId, sessionId, query, i18n.language, t,agentsOnly]);
  return (
    <div
      ref={popup}
      className="composer-mentions"
      data-invitation={agentsOnly || undefined}
      aria-label={t("conversation.mentions")}
      data-preview={preview ? true : undefined}
    >
      {(agentsOnly || matches.length > 0) && (
        <div className="composer-mentions-heading">
          {t("conversation.turnAgent")}
          <Tooltip content={t("conversation.closeMentions")}>
            <IconButton
              type="button"
              variant="ghost"
              aria-label={t("conversation.closeMentions")}
              onClick={onClose}
            >
              <X size={14} />
            </IconButton>
          </Tooltip>
        </div>
      )}
      <div role="status">
        {agentsOnly && !listTurnAgents
          ? t("conversation.inviteBotProject")
          : (loading || agentsLoading) && !count
          ? t("conversation.contextSearching")
          : error ||
            (agentError
              ? t("conversation.turnAgentUnavailable")
              : !count
                ? t("conversation.contextEmpty")
                : "")}
      </div>
      <div ref={list} role="listbox" aria-label={t("conversation.mentions")}>
        {matches.map((agent, index) => (
          <Button
            key={JSON.stringify(agent.reference)}
            type="button"
            variant={index === selected ? "secondary" : "ghost"}
            role="option"
            className="composer-turn-agent"
            aria-selected={index === selected}
            onClick={() => onSelect(agent)}
          >
            <Bot size={15} aria-hidden="true" />
            <strong>{agent.name}</strong>
          </Button>
        ))}
        {items.map((item, index) => (
          <Button
            type="button"
            variant={
              index + matches.length === selected ? "secondary" : "ghost"
            }
            role="option"
            aria-selected={index + matches.length === selected}
            key={JSON.stringify([item.providerId, item.resourceId])}
            onClick={() => void inspect(item)}
          >
            {describeReference?.(item)?.icon ?? <AtSign size={15} aria-hidden="true" />}
            <span>
              <strong>{item.title}</strong>
            </span>
          </Button>
        ))}
      </div>
      {previewLoading && (
        <p role="status">{t("conversation.contextSearching")}</p>
      )}
      {!!Object.keys(pages).length && (
        <Button
          variant="ghost"
          type="button"
          disabled={loading}
          onClick={() => void loadMore()}
        >
          {t("conversation.moreReferences")}
        </Button>
      )}
      {preview && (
        <section aria-label={t("conversation.contextPreview")}>
          <strong>{preview.reference.title}</strong>
          <span>
            {" "}
            · {preview.text.length} {t("conversation.characters")}
          </span>
          <pre
            style={{ maxHeight: 120, overflow: "auto", whiteSpace: "pre-wrap" }}
          >
            {preview.text.slice(0, 4000)}
          </pre>
          {preview.truncated ? (
            <p role="alert">{t("conversation.contextLimit")}</p>
          ) : (
            <Button
              type="button"
              size="small"
              onClick={() => onSelect(preview.reference)}
            >
              {t("conversation.addReference")}
            </Button>
          )}
        </section>
      )}
    </div>
  );
}
