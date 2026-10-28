import React, { createContext, useContext } from "react";
import { BlockNoteSchema, defaultBlockSpecs, type BlockSpec } from "@blocknote/core";
import { createReactBlockSpec } from "@blocknote/react";
import { Button, Input, Select } from "@anypal/ui";
import { BookOpen, Globe, Puzzle } from "lucide-react";
import type { KnowledgeBlock } from "../../src/blocks.ts";

export const DocumentContext = createContext<{
  documents: { id: string; title: string }[];
  open: (id: string) => void;
}>({ documents: [], open: () => {} });

const documentReference = createReactBlockSpec({
  type: "documentReference",
  propSchema: { documentId: { default: "" }, title: { default: "" } },
  content: "none",
}, {
  render: ({ block, editor }) => {
    const { documents, open } = useContext(DocumentContext);
    const target = documents.find((item) => item.id === block.props.documentId);
    return <div className="knowledge-reference" contentEditable={false}>
      <BookOpen size={18} aria-hidden />
      <div className="knowledge-reference-picker">
        <Select label="引用文档" value={block.props.documentId} placeholder="选择一篇文档"
          disabled={!editor.isEditable}
          options={[
            ...(!target && block.props.documentId ? [{ value: block.props.documentId, label: `${block.props.title || "文档"}（已不可用）` }] : []),
            ...documents.map((item) => ({ value: item.id, label: item.title })),
          ]}
          onValueChange={(documentId) => editor.updateBlock(block, {
            props: { documentId, title: documents.find((item) => item.id === documentId)?.title ?? "" },
          })} />
      </div>
      <Button size="small" disabled={!target} onClick={() => open(block.props.documentId)}>打开</Button>
    </div>;
  },
});

const webExcerpt = createReactBlockSpec({
  type: "webExcerpt",
  propSchema: { title: { default: "" }, url: { default: "" } },
  content: "inline",
}, {
  render: ({ block, editor, contentRef }) => <div className="knowledge-excerpt">
    <div className="knowledge-excerpt-source" contentEditable={false}>
      <Globe size={18} aria-hidden />
      <div>
        <Input label="摘录标题" hideLabel placeholder="网页标题" value={block.props.title} disabled={!editor.isEditable}
          onChange={(title) => editor.updateBlock(block, { props: { title } })} />
        <Input label="来源网址" hideLabel placeholder="https://" value={block.props.url} disabled={!editor.isEditable}
          onChange={(url) => editor.updateBlock(block, { props: { url } })} />
      </div>
    </div>
    <div className="knowledge-excerpt-content" ref={contentRef} />
  </div>,
});

const unknownBlock = createReactBlockSpec({
  type: "unknownBlock",
  propSchema: { original: { default: "{}" }, originalType: { default: "" } },
  content: "none",
}, {
  render: ({ block }) => <div className="knowledge-unknown" contentEditable={false}>
    <Puzzle size={18} aria-hidden /><span>此块需要扩展支持。原始内容已保留，可继续编辑其他块。</span>
  </div>,
});

/** Add new React block factories here and their text exporters in src/blocks.ts. */
export const customBlockSpecs = {
  documentReference: documentReference(),
  webExcerpt: webExcerpt(),
  unknownBlock: unknownBlock(),
};

// File uploads need a persistent attachment service. Keep this editor text-based.
const { audio: _audio, video: _video, image: _image, file: _file, ...textBlockSpecs } = defaultBlockSpecs;
// 0.56 declares heading.isToggleable as an optional schema entry, which violates
// BlockSpecs' PropSchema index signature. Normalize just that upstream type.
type HeadingProps = { [K in keyof typeof textBlockSpecs.heading.config.propSchema]-?: NonNullable<typeof textBlockSpecs.heading.config.propSchema[K]> };
const heading = textBlockSpecs.heading as BlockSpec<"heading", HeadingProps, "inline">;
export const knowledgeSchema = BlockNoteSchema.create({ blockSpecs: { ...textBlockSpecs, heading, ...customBlockSpecs } });
export type KnowledgeEditor = typeof knowledgeSchema.BlockNoteEditor;

export function toEditorBlocks(blocks: KnowledgeBlock[]): typeof knowledgeSchema.PartialBlock[] {
  return blocks.map((block) => {
    if (!(block.type in knowledgeSchema.blockSchema) || block.type === "unknownBlock") {
      return { id: block.id, type: "unknownBlock", props: { original: JSON.stringify(block), originalType: block.type } };
    }
    return { ...block, children: toEditorBlocks(block.children ?? []) } as typeof knowledgeSchema.PartialBlock;
  });
}

export function fromEditorBlocks(blocks: readonly KnowledgeBlock[]): KnowledgeBlock[] {
  return blocks.map((block) => {
    if (block.type === "unknownBlock") {
      const original = JSON.parse(String(block.props?.original)) as KnowledgeBlock;
      const appended = fromEditorBlocks(block.children ?? []);
      return { ...original, id: block.id, ...(appended.length ? { children: [...(original.children ?? []), ...appended] } : {}) };
    }
    return { ...block, children: fromEditorBlocks(block.children ?? []) };
  });
}
