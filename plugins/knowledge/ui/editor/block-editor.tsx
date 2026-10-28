import React, { useEffect, useMemo, useState } from "react";
import { filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from "@blocknote/core";
import { zh } from "@blocknote/core/locales";
import { BlockNoteView } from "@blocknote/mantine";
import { getDefaultReactSlashMenuItems, SuggestionMenuController, useCreateBlockNote } from "@blocknote/react";
import { BookOpen, Globe } from "lucide-react";
import { Menu } from "@anypal/ui";
import { blocksToMarkdown, type KnowledgeBlock } from "../../src/blocks.ts";
import { fromEditorBlocks, knowledgeSchema, toEditorBlocks, type KnowledgeEditor } from "./blocks.tsx";
import "@blocknote/mantine/style.css";

export interface BlockEditorProps {
  content: string;
  blocks?: KnowledgeBlock[] | undefined;
  theme: "light" | "dark";
  onChange: (blocks: KnowledgeBlock[], content: string) => void;
  onError: (message: string) => void;
  onReady: (ready: boolean) => void;
  focusBlock?: { id: string; request: number } | undefined;
}

function customMenuItems(editor: KnowledgeEditor) {
  return [
    { title: "文档引用", subtext: "链接到知识库中的另一篇文档", group: "知识库", aliases: ["reference", "document", "wendang"],
      icon: <BookOpen size={18} />, menuIcon: BookOpen, onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "documentReference" }) },
    { title: "网页摘录", subtext: "保存来源网址和摘录正文", group: "知识库", aliases: ["web", "excerpt", "zhailu"],
      icon: <Globe size={18} />, menuIcon: Globe, onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "webExcerpt" }) },
  ];
}

export function BlockEditor(props: BlockEditorProps) {
  const editor = useCreateBlockNote({ schema: knowledgeSchema, dictionary: zh,
    ...(props.blocks ? { initialContent: toEditorBlocks(props.blocks) } : {}),
  });
  const [ready, setReady] = useState(!!props.blocks);
  const items = useMemo(() => customMenuItems(editor), [editor]);
  useEffect(() => {
    // Imported Markdown is converted in memory. Only a user edit triggers a save.
    if (!props.blocks) {
      try {
        const blocks = editor.tryParseMarkdownToBlocks(props.content);
        if (blocks.length) editor.replaceBlocks(editor.document, blocks);
        setReady(true);
      } catch {
        props.onError("Markdown 转换失败，原文已保留。请导出 Markdown 后重试。");
        return;
      }
    }
    props.onReady(true);
  }, [editor]);

  useEffect(() => {
    if (!ready || !props.focusBlock) return;
    const block = editor.getBlock(props.focusBlock.id);
    if (!block) return;
    editor.setTextCursorPosition(block, "start");
    editor.focus();
    const element = editor.domElement?.querySelector<HTMLElement>(`[data-id="${CSS.escape(block.id)}"]`);
    element?.scrollIntoView({ block: "center", behavior: "instant" });
    element?.animate?.([{ backgroundColor: "var(--mu-soft)" }, { backgroundColor: "transparent" }], {
      duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 900,
    });
  }, [ready, props.focusBlock, editor]);

  return <>
    <div className="knowledge-block-tools">
      <Menu label="插入块" className="knowledge-insert-menu" triggerContent="插入块" items={items.map((item) => ({ label: item.title, icon: item.menuIcon,
        onSelect: () => { editor.focus(); item.onItemClick(); } }))} />
      <span>输入 / 插入块，拖动左侧手柄调整顺序</span>
    </div>
    <div className="knowledge-block-scroll" aria-label="块编辑器" aria-busy={!ready}>
      <BlockNoteView editor={editor} theme={props.theme} editable={ready} slashMenu={false}
        onChange={() => {
          if (!ready) return;
          const blocks = fromEditorBlocks(editor.document);
          props.onChange(blocks, blocksToMarkdown(blocks));
        }}>
        <SuggestionMenuController triggerCharacter="/" getItems={async (query) =>
          filterSuggestionItems([...getDefaultReactSlashMenuItems(editor), ...items], query)} />
      </BlockNoteView>
    </div>
  </>;
}

export class EditorBoundary extends React.Component<{ children: React.ReactNode; onError: (message: string) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) {
    console.error("Knowledge editor could not load", error);
    this.props.onError("编辑器无法读取这篇文档，原始内容已保留。请导出文档备份后重新打开。");
  }
  render() {
    return this.state.failed ? <div role="alert" className="knowledge-editor-empty">编辑器加载失败。请使用上方导出按钮备份文档。</div> : this.props.children;
  }
}
