// Adapted from octop-gateway 1.0.0 channels/telegram/format_html.py (MIT).
// Copyright (c) 2026 Octop; see ../../THIRD_PARTY_NOTICES.
const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Telegram's supported HTML subset, retaining literal code and escaping links. */
export function markdownToTelegramHtml(input: string): string {
  const placeholders: string[] = [];
  const placeholder = (value: string) =>
    `\0PH${placeholders.push(value) - 1}\0`;
  let text = input.replace(
    /```(\w*)\n?([\s\S]*?)```/g,
    (_match, language: string, code: string) =>
      placeholder(
        language
          ? `<pre><code class="language-${escapeHtml(language)}">${escapeHtml(code)}</code></pre>`
          : `<pre>${escapeHtml(code)}</pre>`,
      ),
  );
  text = text.replace(/`([^`\n]+)`/g, (_match, code: string) =>
    placeholder(`<code>${escapeHtml(code)}</code>`),
  );
  text = text.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    (_match, label: string, url: string) =>
      placeholder(
        `<a href="${escapeHtml(url).replaceAll('"', "&quot;")}">${escapeHtml(label)}</a>`,
      ),
  );
  text = escapeHtml(text)
    .replace(/^[*\-_]{3,}\s*$/gm, "———")
    .replace(/^#{1,6}\s+(.+?)$/gm, "<b>$1</b>");
  const lines: string[] = [],
    quote: string[] = [];
  const flush = () => {
    if (quote.length) {
      lines.push(`<blockquote>${quote.join("\n")}</blockquote>`);
      quote.length = 0;
    }
  };
  for (const line of text.split("\n")) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("&gt; ")) quote.push(trimmed.slice(5));
    else if (trimmed === "&gt;") quote.push("");
    else {
      flush();
      lines.push(line);
    }
  }
  flush();
  text = lines
    .join("\n")
    .replace(/^(\s*)[*\-]\s+/gm, "$1• ")
    .replace(/\|\|(.+?)\|\|/g, "<tg-spoiler>$1</tg-spoiler>")
    .replace(/\*{3}(.+?)\*{3}/g, "<b><i>$1</i></b>")
    .replace(/\*{2}(.+?)\*{2}/g, "<b>$1</b>")
    .replace(/__(.+?)__/g, "<b>$1</b>")
    .replace(/(?<!\w)\*(.+?)\*(?!\w)/g, "<i>$1</i>")
    .replace(/(?<!\w)_(.+?)_(?!\w)/g, "<i>$1</i>")
    .replace(/~~(.+?)~~/g, "<s>$1</s>");
  return text.replace(
    /\0PH(\d+)\0/g,
    (_match, index: string) => placeholders[Number(index)] ?? "",
  );
}
