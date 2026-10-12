import {
  useEffect,
  useState,
  useRef,
  useImperativeHandle,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import { AtSign } from "@modera/ui/icons";
import type { ComposerContextReference } from "@modera/contracts";

export interface MentionNavigation {
  key(key: string): void;
}
export function ComposerMentions({
  projectId,
  sessionId,
  query,
  onSelect,
  onClose,
  navigation,
}: {
  navigation: Ref<MentionNavigation>;
  projectId: string;
  sessionId?: string | undefined;
  query: string;
  onSelect: (reference: ComposerContextReference) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation("core");
  const [items, setItems] = useState<ComposerContextReference[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(0);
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
        const result = await window.modera.composer.call({
          projectId,
          ...(sessionId ? { sessionId } : {}),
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
    } catch (cause) {
      if (version === searchVersion.current) setError(String(cause));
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
    const version = ++previewVersion.current;
    setPreviewLoading(true);
    setError("");
    try {
      const result = await window.modera.composer.call({
        projectId,
        ...(sessionId ? { sessionId } : {}),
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
    } catch (cause) {
      if (version === previewVersion.current) setError(String(cause));
    } finally {
      if (version === previewVersion.current) setPreviewLoading(false);
    }
  }
  useImperativeHandle(
    navigation,
    () => ({
      key(key) {
        if (!items.length) return;
        if (key === "Enter") {
          if (preview && !preview.truncated) {
            onSelect(preview.reference);
            return;
          }
          const item = items[selected % items.length];
          if (item && !previewLoading) void inspect(item);
        } else {
          setPreview(null);
          previewVersion.current++;
          setPreviewLoading(false);
          setSelected(
            (value) =>
              (value + (key === "ArrowDown" ? 1 : -1) + items.length) %
              items.length,
          );
        }
      },
    }),
    [items, selected, onSelect, preview, previewLoading],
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
    const timer = setTimeout(() => {
      void (async () => {
        const providers = (await window.modera.composer.list(projectId)).filter(
          (item) => item.kind === "mentionProvider",
        );
        const results = await Promise.allSettled(
          providers.map(async (provider) => {
            const result = await window.modera.composer.call({
              projectId,
              ...(sessionId ? { sessionId } : {}),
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
        .catch((cause) => {
          if (active) setError(String(cause));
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
  }, [projectId, sessionId, query, i18n.language, t]);
  return (
    <div className="composer-mentions" aria-label={t("conversation.mentions")}>
      <div role="status">
        {loading
          ? t("conversation.contextSearching")
          : error || (!items.length ? t("conversation.contextEmpty") : "")}
      </div>
      <div role="listbox" aria-label={t("conversation.mentions")}>
        {items.map((item, index) => (
          <button
            type="button"
            role="option"
            aria-selected={index === selected}
            key={JSON.stringify([item.providerId, item.resourceId])}
            onClick={() => void inspect(item)}
          >
            <AtSign size={15} aria-hidden="true" />
            <span>
              <strong>{item.title}</strong>
              <small>{item.providerId}</small>
            </span>
          </button>
        ))}
      </div>
      {previewLoading && (
        <p role="status">{t("conversation.contextSearching")}</p>
      )}
      {!!Object.keys(pages).length && (
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadMore()}
        >
          {t("conversation.moreReferences")}
        </button>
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
            <button type="button" onClick={() => onSelect(preview.reference)}>
              {t("conversation.addReference")}
            </button>
          )}
        </section>
      )}
      <button type="button" onClick={onClose}>
        {t("conversation.closeMentions")}
      </button>
    </div>
  );
}
