import { domainUiRequest } from "../../app/project-scope";
import { applicationServices } from "@anypal/plugin-sdk/application-clients";
import { domainProjectId } from "../../app/project-scope";
import type { ConversationWorkflowSummary as ConversationSummary } from "@anypal/contracts/conversation-workflow";
import { applicationPlatform } from "@anypal/plugin-sdk/application";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ListPlus, Search } from "@anypal/ui/icons";
import { Button } from "@anypal/ui/primitives";
import { ChatToolbarButton } from "@anypal/ui/chat";
import { Dialog } from "@anypal/ui/dialog";
import type { PluginUiView } from "@anypal/contracts";

interface Props {
  readonly projectId: string;
  readonly contributionId: string;
  readonly workspaceKey: string;
  readonly actionId: string;
  readonly disabled: boolean;
  readonly onMounted: (view: PluginUiView) => void;
}

export function WorkbenchSessionPicker(props: Props): React.JSX.Element {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh"),
    title = zh ? "添加已有会话" : "Add existing conversations";
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(false);
  const [items, setItems] = useState<readonly ConversationSummary[]>([]),
    [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState(""),
    [error, setError] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true);
    setError("");
    setItems([]);
    setSelected([]);
    setQuery("");
    void applicationServices()
      .conversations.list(domainProjectId(props.projectId))
      .then((result) => {
        if (!current) return;
        setItems(
          result.filter(
            (item) =>
              !item.deletedAt &&
              item.projectId === domainProjectId(props.projectId),
          ),
        );
      })
      .catch((cause) => {
        if (current) setError(String(cause));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [open, props.projectId]);
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = items.filter((item) =>
    terms.every((term) => item.title.toLocaleLowerCase().includes(term)),
  );
  const mount = async () => {
    if (busy || props.disabled || !selected.length) return;
    setBusy(true);
    setError("");
    try {
      const view = await applicationPlatform().ui.uiRequest(
        domainUiRequest({
          id: props.contributionId,
          projectId: props.projectId,
          sessionId: "",
          locale: i18n.language,
          action: {
            id: props.actionId,
            value: JSON.stringify({
              canvasId: props.workspaceKey,
              sessionIds: selected,
            }),
          },
        }),
      );
      if (alive.current) {
        if (view.conversationView?.workspaceKey !== props.workspaceKey)
          throw new Error(
            zh ? "画布已切换，请重新打开" : "Canvas changed; reopen the picker",
          );
        props.onMounted(view);
        setOpen(false);
      }
    } catch (cause) {
      if (alive.current) setError(String(cause));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return (
    <>
      <ChatToolbarButton
        title={title}
        aria-label={title}
        disabled={props.disabled}
        onClick={() => setOpen(true)}
      >
        <ListPlus size={16} />
      </ChatToolbarButton>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
        title={title}
        icon={<ListPlus size={19} />}
        className="native-session-picker"
        footer={
          <Button
            disabled={busy || loading || props.disabled || !selected.length}
            loading={busy}
            onClick={() => void mount()}
          >
            {zh
              ? `添加 ${selected.length || ""}`
              : `Add ${selected.length || ""}`}
          </Button>
        }
      >
        <div className="native-session-filter">
          <Search size={16} />
          <input
            autoFocus
            maxLength={200}
            aria-label={zh ? "搜索原生会话" : "Search native conversations"}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {loading ? (
          <p role="status">{zh ? "正在读取会话…" : "Loading conversations…"}</p>
        ) : (
          <>
            <p className="native-session-count">
              {zh
                ? `${Math.min(matches.length, 100)} / ${matches.length} 个会话`
                : `${Math.min(matches.length, 100)} / ${matches.length} conversations`}
            </p>
            <div className="native-session-list">
              {matches.slice(0, 100).map((item) => (
                <label key={item.id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(item.id)}
                    disabled={
                      busy ||
                      props.disabled ||
                      (!selected.includes(item.id) && selected.length >= 8)
                    }
                    onChange={(event) =>
                      setSelected((ids) =>
                        event.target.checked
                          ? [...ids, item.id]
                          : ids.filter((id) => id !== item.id),
                      )
                    }
                  />
                  <span>
                    <strong>
                      {item.title ||
                        (zh ? "未命名会话" : "Untitled conversation")}
                    </strong>
                    <small>
                      {new Date(item.updatedAt).toLocaleString(
                        zh ? "zh-CN" : "en",
                      )}
                    </small>
                  </span>
                </label>
              ))}
            </div>
            {!matches.length && (
              <p>{zh ? "没有匹配的会话" : "No matching conversations"}</p>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="run-error">
            {error}
          </p>
        )}
      </Dialog>
    </>
  );
}
