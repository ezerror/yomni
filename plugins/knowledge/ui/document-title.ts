// File browsing retains the original name; writing uses a document title.
const documentSuffix =
  /^(.+)(\.(?:md|markdown|mdown|mkd|txt|text|pdf|docx?|pptx?|xlsx?|xlsm|csv|tsv|html?|json|png|jpe?g|webp))$/iu;

export function documentTitle(filename: string): string {
  return filename.match(documentSuffix)?.[1] ?? filename;
}

export function documentFilename(
  title: string,
  previousFilename: string,
): string {
  const suffix = previousFilename.match(documentSuffix)?.[2] ?? "";
  let name = title.trim() || "未命名文档";
  if (suffix && name.toLocaleLowerCase().endsWith(suffix.toLocaleLowerCase()))
    name = name.slice(0, -suffix.length) || "未命名文档";
  return name.slice(0, 160 - suffix.length) + suffix;
}
