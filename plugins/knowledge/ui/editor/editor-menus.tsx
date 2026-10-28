import React, { useState } from "react";
import { SideMenuExtension, SuggestionMenu } from "@blocknote/core/extensions";
import {
  useBlockNoteEditor,
  useEditorSelectionChange,
  useEditorChange,
  useExtensionState,
  type DefaultReactSuggestionItem,
  type SuggestionMenuProps,
} from "@blocknote/react";
import {
  EditorBlockActions,
  EditorCommandMenu,
  EditorToolbar,
  EditorToolButton,
  Menu,
  type MenuItem,
} from "@anypal/ui";
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Code,
  Link,
  ChevronDown,
  Palette,
  Type,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  ListChecks,
  Quote,
  CodeXml,
} from "lucide-react";
import {
  fromEditorBlocks,
  toEditorBlocks,
  type KnowledgeEditor,
} from "./blocks.tsx";
import type { KnowledgeBlock } from "../../src/blocks.ts";

export const blockKinds = [
  { type: "paragraph", label: "正文", icon: Type },
  { type: "heading", level: 1, label: "标题 1", icon: Heading1 },
  { type: "heading", level: 2, label: "标题 2", icon: Heading2 },
  { type: "heading", level: 3, label: "标题 3", icon: Heading3 },
  { type: "bulletListItem", label: "无序列表", icon: List },
  { type: "numberedListItem", label: "有序列表", icon: ListOrdered },
  { type: "checkListItem", label: "待办事项", icon: ListChecks },
  { type: "quote", label: "引用", icon: Quote },
  { type: "codeBlock", label: "代码块", icon: CodeXml },
] as const;

export function blockTypeItems(
  editor: KnowledgeEditor,
  ids?: string[],
): MenuItem[] {
  const targets =
    ids ??
    (
      editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block]
    ).map((block) => block.id);
  return blockKinds.map((item) => ({
    label: item.label,
    icon: item.icon,
    onSelect: () => {
      editor.transact(() => {
        for (const id of targets) {
          if ("level" in item)
            editor.updateBlock(id, {
              type: "heading",
              props: { level: item.level },
            });
          else editor.updateBlock(id, { type: item.type });
        }
      });
      editor.focus();
    },
  }));
}
export function PalSuggestionMenu(
  props: SuggestionMenuProps<DefaultReactSuggestionItem>,
) {
  return (
    <EditorCommandMenu
      items={props.items.map((item, index) => ({
        id: String(index),
        label: item.title,
        description: item.subtext,
        group: item.group,
        icon: item.icon,
      }))}
      selectedIndex={props.selectedIndex}
      loading={props.loadingState !== "loaded"}
      onSelect={(index) => props.onItemClick?.(props.items[index]!)}
    />
  );
}

export function PalFormattingToolbar({ onLink }: { onLink(): void }) {
  const editor = useBlockNoteEditor() as KnowledgeEditor;
  const [, refresh] = useState(0);
  useEditorSelectionChange(() => refresh((value) => value + 1), editor);
  useEditorChange(() => refresh((value) => value + 1), editor);
  const styles = editor.getActiveStyles();
  const block = editor.getTextCursorPosition().block;
  const kind = blockKinds.find(
    (item) =>
      item.type === block.type &&
      (!("level" in item) ||
        item.level === (block.props as { level?: number }).level),
  );
  return (
    <EditorToolbar>
      <Menu
        label="转换文字类型"
        triggerContent={
          <>
            {kind?.label ?? "正文"}
            <ChevronDown size={12} />
          </>
        }
        items={blockTypeItems(editor)}
      />
      <span className="mu-editor-divider" />
      {(
        [
          ["bold", "加粗", Bold],
          ["italic", "斜体", Italic],
          ["underline", "下划线", Underline],
          ["strike", "删除线", Strikethrough],
          ["code", "行内代码", Code],
        ] as const
      ).map(([style, label, Icon]) => (
        <EditorToolButton
          key={style}
          label={label}
          icon={<Icon size={15} />}
          active={!!styles[style]}
          onClick={() => {
            editor.toggleStyles({ [style]: true });
            editor.focus();
          }}
        />
      ))}
      <span className="mu-editor-divider" />
      <Menu
        label="文字颜色"
        triggerContent={<Palette size={15} />}
        items={[
          {
            label: "默认文字",
            onSelect: () => {
              editor.removeStyles({
                textColor: "default",
                backgroundColor: "default",
              });
              editor.focus();
            },
          },
          ...(
            [
              ["gray", "灰色"],
              ["red", "红色"],
              ["orange", "橙色"],
              ["green", "绿色"],
              ["blue", "蓝色"],
              ["purple", "紫色"],
            ] as const
          ).map(([color, name]) => ({
            label: name + "文字",
            onSelect: () => {
              editor.addStyles({ textColor: color });
              editor.focus();
            },
          })),
          {
            label: "黄色标记",
            separatorBefore: true,
            onSelect: () => {
              editor.addStyles({ backgroundColor: "yellow" });
              editor.focus();
            },
          },
        ]}
      />
      <EditorToolButton
        label="编辑链接"
        icon={<Link size={15} />}
        onClick={onLink}
      />
    </EditorToolbar>
  );
}

const cloneBlocks = (blocks: KnowledgeBlock[]): KnowledgeBlock[] =>
  blocks.map((block) => ({
    ...block,
    id: crypto.randomUUID(),
    children: cloneBlocks(block.children ?? []),
  }));
export function PalSideMenu() {
  const editor = useBlockNoteEditor() as KnowledgeEditor;
  const state = useExtensionState(SideMenuExtension, { editor });
  const sideMenu = editor.getExtension(SideMenuExtension);
  const block = state?.block ? editor.getBlock(state.block.id) : undefined;
  if (!block || !sideMenu) return null;
  const move = (direction: "before" | "after") => {
    const target =
      direction === "before"
        ? editor.getPrevBlock(block)
        : editor.getNextBlock(block);
    if (!target) return;
    editor.transact(() => {
      editor.removeBlocks([block]);
      editor.insertBlocks(
        toEditorBlocks(fromEditorBlocks([block])),
        target,
        direction,
      );
    });
    editor.setTextCursorPosition(block.id, "start");
    editor.focus();
  };
  return (
    <EditorBlockActions
      onInsert={() => {
        const empty = Array.isArray(block.content) && !block.content.length;
        const target = empty
          ? block
          : editor.insertBlocks([{ type: "paragraph" }], block, "after")[0]!;
        editor.setTextCursorPosition(target);
        editor.focus();
        editor.getExtension(SuggestionMenu)?.openSuggestionMenu("/");
      }}
      onDragStart={(event) => sideMenu.blockDragStart(event, block)}
      onDragEnd={sideMenu.blockDragEnd}
      onOpenChange={(open) =>
        open ? sideMenu.freezeMenu() : sideMenu.unfreezeMenu()
      }
      actions={[
        { label: "转换为", children: blockTypeItems(editor, [block.id]) },
        {
          label: "复制块",
          onSelect: () => {
            const next = editor.insertBlocks(
              toEditorBlocks(cloneBlocks(fromEditorBlocks([block]))),
              block,
              "after",
            );
            editor.setTextCursorPosition(next[0]!);
            editor.focus();
          },
        },
        {
          label: "向上移动",
          disabled: !editor.getPrevBlock(block),
          onSelect: () => move("before"),
        },
        {
          label: "向下移动",
          disabled: !editor.getNextBlock(block),
          onSelect: () => move("after"),
        },
        {
          label: "删除块",
          danger: true,
          separatorBefore: true,
          onSelect: () => {
            editor.removeBlocks([block]);
            editor.focus();
          },
        },
      ]}
    />
  );
}
