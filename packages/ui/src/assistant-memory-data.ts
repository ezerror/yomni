import type { Row } from "./assistant-memory-types.js";
export const row = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
export const items = (value: unknown): Row[] =>
  Array.isArray(row(value).items)
    ? (row(value).items as unknown[]).map(row)
    : [];
export const text = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";
export const content = (value: Row): string =>
  text(
    value.assertion ||
      value.summary ||
      value.content ||
      value.title ||
      value.target_summary ||
      (value.actor === "user" && value.action === "reject" ? value.note : "") ||
      value.headline ||
      value.canonical_name,
  );
export const localDate = (value: unknown): string => {
  const date = new Date(text(value));
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : "";
};
export const download = (content: string, name: string, encoded = false) => {
  const url = URL.createObjectURL(
    new Blob(
      [
        encoded
          ? Uint8Array.from(atob(content), (value) => value.charCodeAt(0))
          : content,
      ],
      { type: encoded ? "application/octet-stream" : "application/json" },
    ),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
