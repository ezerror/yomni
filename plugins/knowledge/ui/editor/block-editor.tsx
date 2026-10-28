import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  filterSuggestionItems,
  insertOrUpdateBlockForSlashMenu,
} from "@blocknote/core";
import { SuggestionMenu } from "@blocknote/core/extensions";
import { zh } from "@blocknote/core/locales";
import { BlockNoteView } from "@blocknote/mantine";
import {
  getDefaultReactSlashMenuItems,
  SuggestionMenuController,
  FormattingToolbarController,
  SideMenuController,
  useCreateBlockNote,
} from "@blocknote/react";
import {
  BookOpen,
  Globe,
  ListTree,
  Plus,
  Undo2,
  Redo2,
  ChevronDown,
} from "lucide-react";
import {
  Button,
  Dialog,
  Input,
  Menu,
  Tooltip,
  EditorOutline,
  type EditorOutlineItem,
} from "@anypal/ui";
import { blocksToMarkdown, type KnowledgeBlock } from "../../src/blocks.ts";
import {
  fromEditorBlocks,
  knowledgeSchema,
  toEditorBlocks,
  type KnowledgeEditor,
} from "./blocks.tsx";
import {
  PalFormattingToolbar,
  PalSideMenu,
  PalSuggestionMenu,
} from "./editor-menus.tsx";

export interface BlockEditorProps {
  title?: React.ReactNode;
  content: string;
  blocks?: KnowledgeBlock[] | undefined;
  theme: "light" | "dark";
  onChange: (blocks: KnowledgeBlock[], content: string) => void;
  onError: (message: string) => void;
  onReady: (ready: boolean) => void;
  onSave?: (() => void) | undefined;
  onComposingChange?: ((composing: boolean) => void) | undefined;
  uploadFile?: ((file: File) => Promise<string>) | undefined;
  resolveFileUrl?: ((url: string) => Promise<string>) | undefined;
  focusBlock?: { id: string; request: number } | undefined;
}
function customMenuItems(editor: KnowledgeEditor) {
  return [
    {
      title: "文档引用",
      subtext: "链接到知识库中的另一篇文档",
      group: "知识库",
      aliases: ["reference", "document", "wendang"],
      icon: <BookOpen size={16} />,
      menuIcon: BookOpen,
      onItemClick: () =>
        insertOrUpdateBlockForSlashMenu(editor, { type: "documentReference" }),
    },
    {
      title: "网页摘录",
      subtext: "保留来源与摘录正文",
      group: "知识库",
      aliases: ["web", "excerpt", "zhailu"],
      icon: <Globe size={16} />,
      menuIcon: Globe,
      onItemClick: () =>
        insertOrUpdateBlockForSlashMenu(editor, { type: "webExcerpt" }),
    },
  ];
}
const inlineText = (value: unknown): string =>
  typeof value === "string"
    ? value
    : Array.isArray(value)
      ? value.map(inlineText).join("")
      : value && typeof value === "object"
        ? inlineText(
            (value as { text?: unknown; content?: unknown }).text ??
              (value as { content?: unknown }).content,
          )
        : "";
function documentHeadings(
  blocks: readonly KnowledgeBlock[],
): EditorOutlineItem[] {
  return blocks.flatMap((block) => [
    ...(block.type === "heading"
      ? [
          {
            id: block.id,
            label: inlineText(block.content) || "未命名标题",
            level: Math.max(1, Math.min(3, Number(block.props?.level) || 1)),
          },
        ]
      : []),
    ...documentHeadings(block.children ?? []),
  ]);
}

export function BlockEditor(props: BlockEditorProps) {
  const latest = useRef(props);
  latest.current = props;
  const composing = useRef(false);
  // Editor lifetime is document-bound; callbacks read current props without resetting history.
  const editor = useCreateBlockNote({
    schema: knowledgeSchema,
    dictionary: {
      ...zh,
      placeholders: {
        ...zh.placeholders,
        default: "输入文字，或按 / 插入内容",
      },
    },
    ...(props.blocks ? { initialContent: toEditorBlocks(props.blocks) } : {}),
    uploadFile: (file: File) =>
      latest.current.uploadFile
        ? latest.current.uploadFile(file)
        : Promise.reject(new Error("当前文档暂时无法上传附件")),
    resolveFileUrl: (url: string) =>
      latest.current.resolveFileUrl
        ? latest.current.resolveFileUrl(url)
        : Promise.resolve(url),
  });
  const [ready, setReady] = useState(!!props.blocks);
  const [outlineOpen, setOutlineOpen] = useState(innerWidth >= 1200);
  const [headings, setHeadings] = useState<EditorOutlineItem[]>([]);
  const [activeId, setActiveId] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const [link, setLink] = useState<{
    url: string;
    text: string;
    apply(url: string, text: string): void;
  }>();
  const [linkUrl, setLinkUrl] = useState(""),
    [linkText, setLinkText] = useState("");
  const openLink = useCallback(() => {
    const bookmark = editor.prosemirrorState.selection.getBookmark();
    const url = editor.getSelectedLinkUrl() ?? "",
      text = editor.getSelectedText();
    setLinkUrl(url);
    setLinkText(text);
    setLink({
      url,
      text,
      apply(url: string, text: string) {
        editor.transact((tr) => tr.setSelection(bookmark.resolve(tr.doc)));
        editor.createLink(url, text || url);
        editor.focus();
      },
    });
  }, [editor]);
  const Toolbar = useMemo(
    () =>
      function Toolbar() {
        return <PalFormattingToolbar onLink={openLink} />;
      },
    [openLink],
  );
  const items = useMemo(() => customMenuItems(editor), [editor]);
  const slashItems = useMemo(
    () => [...getDefaultReactSlashMenuItems(editor), ...items],
    [editor, items],
  );
  useEffect(() => {
    if (!props.blocks) {
      try {
        const blocks = editor.tryParseMarkdownToBlocks(props.content);
        if (blocks.length) editor.replaceBlocks(editor.document, blocks);
      } catch {
        props.onError(
          "Markdown 转换失败，原文已保留。请导出 Markdown 后重试。",
        );
        return;
      }
    }
    setReady(true);
    props.onReady(true);
    const refresh = () => {
      const next = documentHeadings(editor.document);
      setHeadings((current) =>
        JSON.stringify(current) === JSON.stringify(next) ? current : next,
      );
    };
    refresh();
    return editor.onChange(refresh);
  }, [editor]);
  const locate = useCallback(
    (id: string) => {
      const block = editor.getBlock(id);
      if (!block) return;
      editor.setTextCursorPosition(block, "start");
      editor.focus();
      setActiveId(id);
      editor.domElement
        ?.querySelector<HTMLElement>('[data-id="' + CSS.escape(id) + '"]')
        ?.scrollIntoView({ block: "start", behavior: "instant" });
    },
    [editor],
  );
  useEffect(() => {
    if (ready && props.focusBlock) locate(props.focusBlock.id);
  }, [ready, props.focusBlock, locate]);
  useEffect(() => {
    if (!ready || !headings.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const first = entries
          .filter((entry) => entry.isIntersecting)
          .sort(
            (a, b) => a.boundingClientRect.top - b.boundingClientRect.top,
          )[0];
        if (first) setActiveId(first.target.getAttribute("data-id") || "");
      },
      { root: scroll.current, rootMargin: "0px 0px -70% 0px", threshold: 0 },
    );
    for (const heading of headings) {
      const node = editor.domElement?.querySelector(
        '[data-id="' + CSS.escape(heading.id) + '"]',
      );
      if (node) observer.observe(node);
    }
    return () => observer.disconnect();
  }, [editor, ready, headings]);
  useEffect(() => () => latest.current.onComposingChange?.(false), []);
  const add = () => {
    editor.focus();
    editor.getExtension(SuggestionMenu)?.openSuggestionMenu("/");
  };
  const validLink = (() => {
    try {
      const url = new URL(linkUrl);
      return ["https:", "http:", "mailto:"].includes(url.protocol);
    } catch {
      return false;
    }
  })();
  return (
    <div
      className="knowledge-authoring"
      data-outline={outlineOpen}
      onCompositionStart={() => {
        composing.current = true;
        props.onComposingChange?.(true);
      }}
      onCompositionEnd={() => {
        composing.current = false;
        props.onComposingChange?.(false);
      }}
      onKeyDownCapture={(event) => {
        if (
          event.nativeEvent.isComposing ||
          composing.current ||
          !(event.ctrlKey || event.metaKey)
        )
          return;
        if (event.key.toLowerCase() === "s") {
          event.preventDefault();
          latest.current.onSave?.();
        }
        if (
          event.key.toLowerCase() === "k" &&
          !link &&
          (event.target as HTMLElement).isContentEditable
        ) {
          event.preventDefault();
          openLink();
        }
      }}
    >
      <div className="knowledge-writing-tools">
        <Tooltip content="撤销 (Ctrl+Z)">
          <Button
            variant="quiet"
            size="icon"
            aria-label="撤销"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              editor.undo();
              editor.focus();
            }}
          >
            <Undo2 size={15} />
          </Button>
        </Tooltip>
        <Tooltip content="重做 (Ctrl+Shift+Z)">
          <Button
            variant="quiet"
            size="icon"
            aria-label="重做"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              editor.redo();
              editor.focus();
            }}
          >
            <Redo2 size={15} />
          </Button>
        </Tooltip>
        <Menu
          className="knowledge-insert-menu"
          label="插入块"
          triggerContent={
            <>
              <Plus size={14} />
              <ChevronDown size={11} />
            </>
          }
          items={[
            { label: "所有内容…", onSelect: add },
            ...items.map((item) => ({
              label: item.title,
              icon: item.menuIcon,
              onSelect: () => {
                editor.focus();
                item.onItemClick();
              },
            })),
          ]}
        />
        <Tooltip content="文档目录">
          <Button
            variant="quiet"
            size="icon"
            aria-label="文档目录"
            aria-pressed={outlineOpen}
            onClick={() => setOutlineOpen(!outlineOpen)}
          >
            <ListTree size={15} />
          </Button>
        </Tooltip>
      </div>
      <div className="knowledge-writing-body">
        <div
          ref={scroll}
          className="knowledge-block-scroll"
          aria-label="块编辑器"
          aria-busy={!ready}
        >
          <div className="knowledge-page-title">{props.title}</div>
          <BlockNoteView
            editor={editor}
            theme={props.theme}
            editable={ready}
            slashMenu={false}
            formattingToolbar={false}
            sideMenu={false}
            onChange={() => {
              if (!ready) return;
              const blocks = fromEditorBlocks(editor.document);
              props.onChange(blocks, blocksToMarkdown(blocks));
            }}
          >
            <SuggestionMenuController
              triggerCharacter="/"
              getItems={async (query) =>
                filterSuggestionItems(slashItems, query)
              }
              suggestionMenuComponent={PalSuggestionMenu}
            />
            <FormattingToolbarController formattingToolbar={Toolbar} />
            <SideMenuController
              sideMenu={PalSideMenu}
              floatingUIOptions={{ useFloatingOptions: { middleware: [] } }}
            />
          </BlockNoteView>
        </div>
        {outlineOpen && (
          <aside className="knowledge-document-outline">
            <EditorOutline
              items={headings}
              activeId={activeId}
              onNavigate={locate}
            />
          </aside>
        )}
      </div>
      <Dialog
        open={!!link}
        title="编辑链接"
        onOpenChange={(open) => {
          if (!open) {
            setLink(undefined);
            editor.focus();
          }
        }}
        className="knowledge-link-dialog"
        footer={
          <>
            <Button
              variant="quiet"
              size="small"
              onClick={() => {
                setLink(undefined);
                editor.focus();
              }}
            >
              取消
            </Button>
            <Button
              size="small"
              variant="primary"
              disabled={!validLink}
              onClick={() => {
                try {
                  link?.apply(linkUrl, linkText);
                  setLink(undefined);
                } catch {
                  props.onError("链接未能更新，请重新选择文字后重试。");
                }
              }}
            >
              应用链接
            </Button>
          </>
        }
      >
        <Input label="链接文字" value={linkText} onChange={setLinkText} />
        <Input
          label="链接地址"
          value={linkUrl}
          onChange={setLinkUrl}
          autoFocus
          placeholder="https://"
        />
      </Dialog>
    </div>
  );
}

export class EditorBoundary extends React.Component<
  { children: React.ReactNode; onError: (message: string) => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    console.error("Knowledge editor could not load", error);
    this.props.onError(
      "编辑器无法读取这篇文档，原始内容已保留。请导出文档备份后重新打开。",
    );
  }
  render() {
    return this.state.failed ? (
      <div role="alert" className="knowledge-editor-empty">
        编辑器加载失败。请使用上方导出按钮备份文档。
      </div>
    ) : (
      this.props.children
    );
  }
}
