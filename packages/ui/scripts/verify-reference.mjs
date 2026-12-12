import { readFile } from "node:fs/promises";
import crypto from "node:crypto";
const root = new URL("../src/reference/", import.meta.url);
const sources = JSON.parse(
  await readFile(new URL("sources.json", root), "utf8"),
);
for (const { project, file, sha256 } of sources) {
  let content = await readFile(new URL(`${project}/${file}`, root), "utf8");
  // Host adaptations for inert handling, localization, embedded presentation and erased type assertions.
  content = content
    .replace(/\r\n/g, "\n")
    .replace(/from "(?:\.\.\/)+icons\.js"/g, 'from "lucide-react"')
    .replace(
      'if (!root || root.closest("[inert]")) return;',
      "if (!root) return;",
    )
    .replace("optionKey(options[idx]!, idx)", "optionKey(options[idx], idx)")
    .replace(
      /  labels\?: \{ progress\?: \(current: number, total: number\) => string; back\?: string; finish\?: string; continue\?: string; other\?: string; otherPlaceholder\?: string; freeTextPlaceholder\?: string \};\n/,
      "",
    )
    .replace("      labels,\n", "")
    // User-answer supplements are supplied by the public UI adapter.
    .replace("  answerSupplement?: React.ReactNode;\n  hasSupplement?: boolean;\n", "")
    .replace("      answerSupplement,\n      hasSupplement = false,\n", "")
    .replace("          {answerSupplement}\n\n", "")
    .replace("if (!text && !hasSupplement) return;", "if (!text) return;")
    .replace("}, [question, qId, writeAnswers, goNext, hasSupplement]);", "}, [question, qId, writeAnswers, goNext]);")
    .replaceAll("(otherText.length > 0 || hasSupplement)", "otherText.length > 0")
    .replace("[options, selectedIds, allowOther, otherText, otherIndex, hasSupplement]", "[options, selectedIds, allowOther, otherText, otherIndex]")
    .replaceAll("(otherText.trim().length > 0 || hasSupplement)", "otherText.trim().length > 0")
    .replaceAll("(otherText.trim().length === 0 && !hasSupplement)", "otherText.trim().length === 0")
    .replace("const showSubmit = isMulti || isFreeText || hasSupplement;", "const showSubmit = isMulti || isFreeText;")
    .replace("          selectedIds: [],\n          skipped: true,", "          selectedIds: prev[qId]?.selectedIds ?? [],\n          otherText: prev[qId]?.otherText,\n          skipped: true,")
    .replace("  headingLevel?: 2 | 3;\n", "")
    .replace("      headingLevel = 3,\n", "")
    .replace(
      '    const QuestionHeading = headingLevel === 2 ? "h2" : "h3";\n',
      "",
    )
    .replace("<QuestionHeading\n", "<h3\n")
    .replace("</QuestionHeading>", "</h3>")
    .replace("  otherLeadingIcon?: React.ReactNode;\n", "")
    .replace("      otherLeadingIcon,\n", "")
    .replace("            leadingIcon={otherLeadingIcon}\n", "")
    .replace("  leadingIcon?: React.ReactNode;\n", "")
    .replace("  leadingIcon,\n", "")
    .replace("      {leadingIcon}\n", "")
    .replaceAll(" ?? labels?.other", "")
    .replace(
      'labels?.otherPlaceholder ?? "Describe in your own words…"',
      '"Describe in your own words…"',
    )
    .replace(
      'labels?.freeTextPlaceholder ?? "Type your answer…"',
      '"Type your answer…"',
    )
    .replace(
      "{labels?.progress ? labels.progress(safeIndex + 1, total) : <>Question {safeIndex + 1} of {total}</>}",
      "Question {safeIndex + 1} of {total}",
    )
    .replace('{labels?.back ?? "Back"}', "Back")
    .replace(
      'labels?.finish ?? "Finish" : labels?.continue ?? "Continue"',
      '"Finish" : "Continue"',
    )
    .replace(
      "const [up, lo] = inside as [Run, Run];",
      "const [up, lo] = inside;",
    );
  if (crypto.createHash("sha256").update(content).digest("hex") !== sha256)
    throw new Error(`Original source changed: ${project}/${file}`);
}
console.log(
  `${sources.length} original component/dependency sources verified (imports relocated; host inert guard; localization and embedded presentation; type-only assertions).`,
);
