import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CapsuleButton } from "@yomni/ui/capsule-toolbar";
import {
  CommandMenuDialog,
  type CommandMenuItem,
} from "@yomni/ui/command-menu";
import { MessageCircleQuestion } from "@yomni/ui/icons";
import { conversationApi } from "../../app/conversation-api";
import { CONVERSATION_QUESTION_SEARCH_QUERY_LIMIT } from "../../../shared/search-limits";

type SearchPage = Awaited<
  ReturnType<typeof conversationApi.searchUserMessages>
>;
type SearchRequest = { query: string; offset: number };
type SearchView = SearchPage & { loading: boolean; failed?: boolean };
type SearchScope = {
  readonly sessionId: string;
  readonly projectId?: string | undefined;
  readonly onOpenMessage: (messageId: string) => Promise<void>;
};

const firstPage: SearchView = { hits: [], loading: true };
const loadMore = "load-more";

export function ConversationQuestionSearch(props: SearchScope) {
  const { t } = useTranslation("core");
  const [open, setOpen] = useState(false);
  return (
    <>
      <CapsuleButton
        title={t("conversation.questionSearch")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <MessageCircleQuestion size={15} />
      </CapsuleButton>
      {open && <QuestionSearchDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

function QuestionSearchDialog({
  sessionId,
  projectId,
  onOpenMessage,
  close,
}: SearchScope & { close: () => void }) {
  const { t, i18n } = useTranslation("core");
  const [request, setRequest] = useState<SearchRequest>({
    query: "",
    offset: 0,
  });
  const [view, setView] = useState<SearchView>(firstPage);
  const tooLong =
    request.query.length > CONVERSATION_QUESTION_SEARCH_QUERY_LIMIT;
  const pending = useRef<AbortController>(undefined);
  const pageAction = useRef(false);
  const dateFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    [i18n.language],
  );

  useEffect(() => {
    if (tooLong) return;
    const controller = new AbortController();
    pending.current = controller;
    const deadline = setTimeout(
      () => {
        const { query, offset } = request;
        void conversationApi
          .searchUserMessages(
            sessionId,
            projectId,
            query,
            offset,
            controller.signal,
          )
          .then(
            (page) => {
              if (controller.signal.aborted) return;
              setView((previous) => {
                const seen = new Set(
                  offset ? previous.hits.map(({ messageId }) => messageId) : [],
                );
                const hits = offset ? [...previous.hits] : [];
                for (const hit of page.hits) {
                  if (seen.has(hit.messageId)) continue;
                  seen.add(hit.messageId);
                  hits.push(hit);
                }
                return {
                  hits,
                  ...(page.nextOffset !== undefined && page.nextOffset > offset
                    ? { nextOffset: page.nextOffset }
                    : {}),
                  loading: false,
                };
              });
            },
            () => {
              if (!controller.signal.aborted)
                setView((previous) => ({
                  ...previous,
                  loading: false,
                  failed: true,
                }));
            },
          );
      },
      request.query && request.offset === 0 ? 120 : 0,
    );
    return () => {
      clearTimeout(deadline);
      controller.abort();
    };
  }, [projectId, request, sessionId, tooLong]);

  const items: CommandMenuItem[] = view.hits.map((hit) => {
    const date = Date.parse(hit.createdAt);
    return {
      id: "message:" + hit.messageId,
      label: hit.excerpt.replace(/\s+/gu, " ").trim(),
      ...(Number.isFinite(date)
        ? { description: dateFormat.format(date) }
        : {}),
    };
  });
  if (view.nextOffset !== undefined) {
    items.push({
      id: loadMore,
      label: t(
        view.loading
          ? "conversation.questionSearchLoading"
          : view.failed
            ? "conversation.questionSearchRetryMore"
            : "conversation.questionSearchMore",
      ),
      disabled: view.loading,
    });
  }

  return (
    <CommandMenuDialog
      open
      title={t("conversation.questionSearch")}
      onOpenChange={(open) => {
        if (open) return;
        // A pagination row keeps the command menu open when its action completes.
        if (pageAction.current) pageAction.current = false;
        else close();
      }}
      items={items}
      filterItems={false}
      placeholder={t("conversation.questionSearchPlaceholder")}
      emptyLabel={
        tooLong
          ? t("conversation.questionSearchShorten", {
              limit: CONVERSATION_QUESTION_SEARCH_QUERY_LIMIT,
            })
          : t(
              view.loading
                ? "conversation.questionSearchLoading"
                : view.failed
                  ? "conversation.questionSearchError"
                  : request.query
                    ? "conversation.questionSearchNoMatches"
                    : "conversation.questionSearchEmpty",
            )
      }
      selectLabel={t("conversation.questionSearchSelect")}
      closeLabel={t("conversation.questionSearchClose")}
      onQueryChange={(value) => {
        const query = value.trim();
        if (query === request.query) return;
        pending.current?.abort();
        setView(firstPage);
        setRequest({ query, offset: 0 });
      }}
      onSelect={async ({ id }) => {
        if (id === loadMore) {
          if (view.nextOffset !== undefined && !view.loading) {
            pageAction.current = true;
            setView((previous) => ({
              ...previous,
              loading: true,
              failed: false,
            }));
            setRequest({ query: request.query, offset: view.nextOffset });
          }
          return;
        }
        try {
          await onOpenMessage(id.slice("message:".length));
        } catch {
          throw new Error(t("conversation.questionSearchJumpError"));
        }
      }}
    />
  );
}
