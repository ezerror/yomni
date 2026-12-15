import {
  elements,
  xml,
  type OfficePage,
  type OfficeField,
} from "./office-archive";
export type Source = OfficePage["source"];
export interface LayoutProps {
  page: OfficePage;
  active?: OfficeField;
  select(field: OfficeField): void;
  edit(field: OfficeField): void;
  tr(en: string, zh: string): string;
}
export const child = (e: Element | undefined | null, name: string) =>
  (e && Array.from(e.children).find((c) => c.localName === name)) || undefined;
export const all = (e: Element | Document | undefined, name: string) =>
  e ? elements(e, name) : [];
export const first = (e: Element | Document | undefined, name: string) =>
  e?.getElementsByTagNameNS("*", name)[0];
export const attr = (e: Element | undefined, name = "val") =>
  e?.getAttribute(name) ?? "";
export const num = (e: Element | undefined, name: string, fallback = 0) => {
  const n = Number(attr(e, name) || fallback);
  return Number.isFinite(n) ? n : fallback;
};
export const rgb = (v?: string) =>
  v && /^(?:[0-9a-f]{2})?[0-9a-f]{6}$/i.test(v) ? "#" + v.slice(-6) : undefined;
export const fill = (e?: Element) =>
  rgb(attr(first(child(e, "solidFill"), "srgbClr")));
export const emu = (n: number) => n / 9525;
export function related({ files, part }: Source, node?: Element) {
  const id = attr(node, "r:id") || attr(node, "r:embed");
  if (!id) return;
  const base = part.slice(0, part.lastIndexOf("/") + 1);
  const data = files[base + "_rels/" + part.slice(base.length) + ".rels"];
  if (!data) return;
  const rel = elements(xml(data), "Relationship").find(
    (e) => attr(e, "Id") === id,
  );
  const target = attr(rel, "Target");
  if (!target || attr(rel, "TargetMode") === "External" || /[:\\]/.test(target))
    return;
  const segments: string[] = [];
  for (const token of (target.startsWith("/") ? target : base + target).split(
    "/",
  )) {
    if (token === "..") {
      if (!segments.pop()) return;
    } else if (token && token !== ".") segments.push(token);
  }
  const path = segments.join("/");
  if (Object.hasOwn(files, path)) return path;
}
export function relatedXml(source: Source, node?: Element) {
  const part = related(source, node);
  if (part && /\.xml$/i.test(part))
    return { part, doc: xml(source.files[part]!), files: source.files };
}
export function picture(source: Source, node?: Element) {
  const part = related(source, node);
  if (!part || !/(?:\.jpe?g|\.png|\.gif|\.webp)$/i.test(part)) return;
  const data = source.files[part]!;
  if (data.length > 8 * 1024 * 1024) return;
  let binary = "";
  for (let i = 0; i < data.length; i += 32768)
    binary += String.fromCharCode(...data.subarray(i, i + 32768));
  return (
    "data:image/" +
    part.split(".").pop()!.toLowerCase().replace(/^jpg$/, "jpeg") +
    ";base64," +
    btoa(binary)
  );
}
export function fieldEvents(
  field: OfficeField | undefined,
  props: LayoutProps,
) {
  if (!field) return {};
  return {
    "data-address": field.address,
    "data-selected": props.active?.address === field.address,
    onClick: () => props.select(field),
    onDoubleClick: () => props.edit(field),
  };
}
