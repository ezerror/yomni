/** Editor-independent document format. Unknown block data is retained verbatim. */
export interface KnowledgeBlock {
  id: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: KnowledgeBlock[];
}

export const MAX_BLOCK_JSON_CHARS = 750_000;
export const BLOCK_FORMAT_VERSION = 1;

export function validateBlocks(value: unknown): KnowledgeBlock[] {
  if (!Array.isArray(value) || !value.length || JSON.stringify(value).length > MAX_BLOCK_JSON_CHARS)
    throw new Error("块内容无效或过长，请拆分文档后保存");
  const ids = new Set<string>();
  let count = 0;
  const visit = (items: unknown[], depth: number) => {
    if (depth > 32) throw new Error("块嵌套过深，请减少嵌套后保存");
    for (const item of items) {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("块格式无效");
      const block = item as Record<string, unknown>;
      if (typeof block.id !== "string" || !block.id || block.id.length > 160 || ids.has(block.id)
        || typeof block.type !== "string" || !block.type || block.type.length > 160
        || ++count > 2_000) throw new Error("块标识无效、重复或数量过多");
      ids.add(block.id);
      if (block.props !== undefined && (!block.props || typeof block.props !== "object" || Array.isArray(block.props)))
        throw new Error("块属性格式无效");
      if (block.children !== undefined) {
        if (!Array.isArray(block.children)) throw new Error("子块格式无效");
        visit(block.children, depth + 1);
      }
    }
  };
  visit(value, 0);
  return structuredClone(value) as KnowledgeBlock[];
}

/** Each custom block registers its text export here as well as its UI spec. */
export const blockTextExporters: Record<string, (block: KnowledgeBlock) => string> = {
  documentReference: (block) => {
    const title = String(block.props?.title || "文档引用");
    const id = String(block.props?.documentId || "");
    return id ? `[${title}](knowledge:${encodeURIComponent(id)})` : title;
  },
  webExcerpt: (block) => {
    const title = String(block.props?.title || "网页摘录");
    const url = String(block.props?.url || "");
    return `${title}${url ? ` (${url})` : ""}\n${inlineMarkdown(block.content)}`;
  },
};

function inlineMarkdown(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(inlineMarkdown).join("");
  if (!value || typeof value !== "object") return "";
  const item = value as Record<string, unknown>;
  let text = typeof item.text === "string" ? item.text : inlineMarkdown(item.content);
  const styles = item.styles as Record<string, unknown> | undefined;
  if (styles?.code) text = `\`${text}\``;
  if (styles?.bold) text = `**${text}**`;
  if (styles?.italic) text = `*${text}*`;
  if (styles?.strike) text = `~~${text}~~`;
  if (item.type === "link" && typeof item.href === "string") text = `[${text}](${item.href})`;
  return text;
}

export function blockMarkdown(block: KnowledgeBlock): string {
  const custom = blockTextExporters[block.type];
  if (custom) return custom(block);
  const text = inlineMarkdown(block.content);
  const props = block.props ?? {};
  switch (block.type) {
    case "heading": return `${"#".repeat(Math.max(1, Math.min(6, Number(props.level) || 1)))} ${text}`;
    case "bulletListItem": case "toggleListItem": return `- ${text}`;
    case "numberedListItem": return `1. ${text}`;
    case "checkListItem": return `- [${props.checked ? "x" : " "}] ${text}`;
    case "quote": return text.split("\n").map((line) => `> ${line}`).join("\n");
    case "codeBlock": {
      const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((run) => run.length + 1)));
      return `${fence}${props.language || ""}\n${text}\n${fence}`;
    }
    case "divider": return "---";
    case "image": return `![${String(props.caption || props.name || "图片").replace(/[\[\]]/g, "")}](${String(props.url || "")})`;
    case "table": {
      const table = block.content as { rows?: { cells: unknown[] }[] } | undefined;
      return (table?.rows ?? []).map((row, index) => {
        const cells = row.cells.map((cell) => inlineMarkdown(cell).replace(/\|/g, "\\|").replace(/\n/g, "<br>"));
        const line = `| ${cells.join(" | ")} |`;
        return index === 0 ? `${line}\n| ${cells.map(() => "---").join(" | ")} |` : line;
      }).join("\n");
    }
    default: return text || [props.name, props.caption, props.url, props.title].filter((v) => typeof v === "string").join(" ");
  }
}

export function blockSources(blocks: readonly KnowledgeBlock[]) {
  const sources: { blockId: string; line: number; text: string }[] = [];
  let line = 1;
  const visit = (items: readonly KnowledgeBlock[], depth = 0) => {
    for (const block of items) {
      const text = blockMarkdown(block).split("\n").map((part) => `${"    ".repeat(depth)}${part}`).join("\n");
      sources.push({ blockId: block.id, line, text });
      line += text.split("\n").length + 1;
      visit(block.children ?? [], depth + 1);
    }
  };
  visit(blocks);
  return sources;
}

export const blocksToMarkdown = (blocks: readonly KnowledgeBlock[]) =>
  blockSources(blocks).map((source) => source.text).join("\n\n");
