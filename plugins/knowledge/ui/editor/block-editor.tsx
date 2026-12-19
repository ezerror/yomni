import { useKnowledgeText } from "../i18n.ts";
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
import {
  FormattingToolbarExtension,
  SuggestionMenu,
} from "@blocknote/core/extensions";
import { en, zh } from "@blocknote/core/locales";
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
} from "@yomni/ui/icons";
import {
  Button,
  Dialog,
  Input,
  Menu,
  Tooltip,
  EditorOutline,
  useUi,
  type EditorOutlineItem,
} from "@yomni/ui";
import { blocksToMarkdown, type KnowledgeBlock } from "../../src/blocks.ts";
import {
  fromEditorBlocks,
  knowledgeSchema,
  toEditorBlocks,
  type KnowledgeEditor,
} from "./blocks.tsx";
import {
  YomniFormattingToolbar,
  YomniSideMenu,
  YomniSuggestionMenu,
} from "./editor-menus.tsx";

export { DocumentContext } from "./blocks.tsx";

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
function customMenuItems(
  editor: KnowledgeEditor,
  t: (message: string) => string,
) {
  return [
    {
      title: t("Document reference"),
      subtext: t("Link to another document in this library"),
      group: t("Knowledge"),
      aliases: ["reference", "document", "wendang"],
      icon: <BookOpen size={16} />,
      menuIcon: BookOpen,
      onItemClick: () =>
        insertOrUpdateBlockForSlashMenu(editor, { type: "documentReference" }),
    },
    {
      title: t("Web excerpt"),
      subtext: t("Keep the source and excerpt together"),
      group: t("Knowledge"),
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
  t: (message: string) => string,
): EditorOutlineItem[] {
  return blocks.flatMap((block) => [
    ...(block.type === "heading"
      ? [
          {
            id: block.id,
            label: inlineText(block.content) || t("Untitled heading"),
            level: Math.max(1, Math.min(3, Number(block.props?.level) || 1)),
          },
        ]
      : []),
    ...documentHeadings(block.children ?? [], t),
  ]);
}

export function BlockEditor(props: BlockEditorProps) {
  const t = useKnowledgeText();
  const { locale } = useUi();
  const dictionary = locale.startsWith("zh") ? zh : en;
  const latest = useRef(props);
  latest.current = props;
  const composing = useRef(false);
  // Editor lifetime is document-bound; callbacks read current props without resetting history.
  const editor = useCreateBlockNote(
    {
      schema: knowledgeSchema,
      dictionary: {
        ...dictionary,
        placeholders: {
          ...dictionary.placeholders,
          default: t("Type text, or press / to insert content"),
        },
      },
      ...(props.blocks ? { initialContent: toEditorBlocks(props.blocks) } : {}),
      uploadFile: (file: File) =>
        latest.current.uploadFile
          ? latest.current.uploadFile(file)
          : Promise.reject(
              new Error(t("Attachments cannot be uploaded to this document")),
            ),
      resolveFileUrl: (url: string) =>
        latest.current.resolveFileUrl
          ? latest.current.resolveFileUrl(url)
          : Promise.resolve(url),
    },
    [locale],
  );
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
        return <YomniFormattingToolbar onLink={openLink} />;
      },
    [openLink],
  );
  const items = useMemo(() => customMenuItems(editor, t), [editor]);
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
          t(
            "Markdown conversion failed. The original is retained. Export Markdown and try again.",
          ),
        );
        return;
      }
    }
    setReady(true);
    props.onReady(true);
    const refresh = () => {
      const next = documentHeadings(editor.document, t);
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
        if (
          event.key.toLowerCase() === "f" &&
          !event.altKey &&
          !event.shiftKey &&
          !link
        ) {
          // Search keeps the editor's selection for returning to the document,
          // but its floating formatting controls must not follow that focus.
          editor
            .getExtension(FormattingToolbarExtension)
            ?.store.setState(false);
        }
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
        <Tooltip content={t("Undo (Ctrl+Z)")}>
          <Button
            variant="quiet"
            size="icon"
            aria-label={t("Undo")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              editor.undo();
              editor.focus();
            }}
          >
            <Undo2 size={15} />
          </Button>
        </Tooltip>
        <Tooltip content={t("Redo (Ctrl+Shift+Z)")}>
          <Button
            variant="quiet"
            size="icon"
            aria-label={t("Redo")}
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
          label={t("Insert block")}
          triggerContent={
            <>
              <Plus size={14} />
              <ChevronDown size={11} />
            </>
          }
          items={[
            { label: t("All blocks…"), onSelect: add },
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
        <Tooltip content={t("Outline")}>
          <Button
            variant="quiet"
            size="icon"
            aria-label={t("Outline")}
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
          aria-label={t("Block editor")}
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
              suggestionMenuComponent={YomniSuggestionMenu}
            />
            <FormattingToolbarController formattingToolbar={Toolbar} />
            <SideMenuController
              sideMenu={YomniSideMenu}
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
        title={t("Edit link")}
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
              {t("Cancel")}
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
                  props.onError(
                    t("Cannot update the link. Select the text and try again."),
                  );
                }
              }}
            >
              {t("Apply link")}
            </Button>
          </>
        }
      >
        <Input label={t("Link text")} value={linkText} onChange={setLinkText} />
        <Input
          label={t("Link URL")}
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
  {
    children: React.ReactNode;
    t: (message: string) => string;
    onError: (message: string) => void;
  },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    const t = this.props.t;
    console.error("Knowledge editor could not load", error);
    this.props.onError(
      t(
        "The editor cannot read this document. Export a backup, then reopen it.",
      ),
    );
  }
  render() {
    const t = this.props.t;
    return this.state.failed ? (
      <div role="alert" className="knowledge-editor-empty">
        {t(
          "The editor could not load. Use Export above to back up the document.",
        )}
      </div>
    ) : (
      this.props.children
    );
  }
}
