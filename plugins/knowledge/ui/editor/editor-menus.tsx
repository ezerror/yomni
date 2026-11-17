import { useKnowledgeText } from "../i18n.ts";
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
} from "@yomni/ui";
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
  Code2 as CodeXml,
} from "@yomni/ui/icons";
import {
  fromEditorBlocks,
  toEditorBlocks,
  type KnowledgeEditor,
} from "./blocks.tsx";
import type { KnowledgeBlock } from "../../src/blocks.ts";

export const blockKinds = [
  { type: "paragraph", label: "Text", icon: Type },
  { type: "heading", level: 1, label: "Heading 1", icon: Heading1 },
  { type: "heading", level: 2, label: "Heading 2", icon: Heading2 },
  { type: "heading", level: 3, label: "Heading 3", icon: Heading3 },
  { type: "bulletListItem", label: "Bulleted list", icon: List },
  { type: "numberedListItem", label: "Numbered list", icon: ListOrdered },
  { type: "checkListItem", label: "To-do list", icon: ListChecks },
  { type: "quote", label: "Quote", icon: Quote },
  { type: "codeBlock", label: "Code block", icon: CodeXml },
] as const;

export function blockTypeItems(
  editor: KnowledgeEditor,
  ids?: string[],
  t: (message: string) => string = (message) => message,
): MenuItem[] {
  const targets =
    ids ??
    (
      editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block]
    ).map((block) => block.id);
  return blockKinds.map((item) => ({
    label: t(item.label),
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
export function YomniSuggestionMenu(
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

export function YomniFormattingToolbar({ onLink }: { onLink(): void }) {
  const t = useKnowledgeText();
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
        label={t("Turn into")}
        triggerContent={
          <>
            {t(kind?.label ?? "Text")}
            <ChevronDown size={12} />
          </>
        }
        items={blockTypeItems(editor, undefined, t)}
      />
      <span className="yomni-editor-divider" />
      {(
        [
          ["bold", t("Bold"), Bold],
          ["italic", t("Italic"), Italic],
          ["underline", t("Underline"), Underline],
          ["strike", t("Strikethrough"), Strikethrough],
          ["code", t("Inline code"), Code],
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
      <span className="yomni-editor-divider" />
      <Menu
        label={t("Text color")}
        triggerContent={<Palette size={15} />}
        items={[
          {
            label: t("Default text"),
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
              ["gray", t("Gray")],
              ["red", t("Red")],
              ["orange", t("Orange")],
              ["green", t("Green")],
              ["blue", t("Blue")],
              ["purple", t("Purple")],
            ] as const
          ).map(([color, name]) => ({
            label: name + t("text"),
            onSelect: () => {
              editor.addStyles({ textColor: color });
              editor.focus();
            },
          })),
          {
            label: t("Yellow highlight"),
            separatorBefore: true,
            onSelect: () => {
              editor.addStyles({ backgroundColor: "yellow" });
              editor.focus();
            },
          },
        ]}
      />
      <EditorToolButton
        label={t("Edit link")}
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
export function YomniSideMenu() {
  const t = useKnowledgeText();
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
        {
          label: t("Turn into"),
          children: blockTypeItems(editor, [block.id], t),
        },
        {
          label: t("Duplicate block"),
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
          label: t("Move up"),
          disabled: !editor.getPrevBlock(block),
          onSelect: () => move("before"),
        },
        {
          label: t("Move down"),
          disabled: !editor.getNextBlock(block),
          onSelect: () => move("after"),
        },
        {
          label: t("Delete block"),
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
