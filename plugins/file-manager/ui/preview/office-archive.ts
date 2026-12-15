import { strFromU8, strToU8, zipSync } from "fflate";
import * as XLSX from "xlsx";
import { inspectArchive } from "./load-document";

export interface OfficeField {
  table?: number;
  display?: string;
  number?: number;
  styleIndex?: number;
  address: string;
  text: string;
  replace?: (value: string) => string;
}
export interface OfficePage {
  title: string;
  rows: OfficeField[][];
  source: { doc: Document; part: string; files: Record<string, Uint8Array> };
}

export function xml(bytes: Uint8Array) {
  const doc = new DOMParser().parseFromString(
    strFromU8(bytes),
    "application/xml",
  );
  if (doc.doctype || doc.querySelector("parsererror"))
    throw new Error("Invalid Office XML");
  return doc;
}
export const elements = (node: Document | Element, name: string) =>
  Array.from(node.getElementsByTagNameNS("*", name));
const encode = (bytes: Uint8Array) => {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 32768)
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
  return btoa(chunks.join(""));
};

// Follow the presentation's display order even after slides have been rearranged.
function slideParts(files: Record<string, Uint8Array>) {
  const refs = elements(
    xml(files["ppt/_rels/presentation.xml.rels"]!),
    "Relationship",
  );
  return elements(xml(files["ppt/presentation.xml"]!), "sldId").map((slide) => {
    const id = Array.from(slide.attributes).find(
      (a) => a.localName === "id" && a.namespaceURI,
    )?.value;
    const target = refs
      .find((r) => r.getAttribute("Id") === id)
      ?.getAttribute("Target");
    if (!target) throw new Error("Missing slide");
    return target.startsWith("/") ? target.slice(1) : "ppt/" + target;
  });
}

function groupParagraphs(doc: Document, fields: Map<Element, OfficeField>) {
  const rows: OfficeField[][] = [];
  const consumed = new Set<Element>();
  const tables = elements(doc, "tbl");
  for (const [paragraph, field] of fields) {
    if (consumed.has(paragraph)) continue;
    const table = paragraph.parentElement?.parentElement?.parentElement;
    // Flatten complex cells to individual paragraphs rather than guessing merged spans.
    if (
      table?.localName === "tbl" &&
      !elements(table, "tbl").length &&
      elements(table, "tc").every((cell) => elements(cell, "p").length === 1)
    ) {
      const tableIndex = tables.indexOf(table);
      for (const tr of elements(table, "tr")) {
        const row = elements(tr, "tc").map((cell) => {
          const p = elements(cell, "p")[0]!;
          consumed.add(p);
          return {
            ...(fields.get(p) ?? { address: "", text: "" }),
            table: tableIndex,
          };
        });
        if (row.length) rows.push(row);
      }
    } else rows.push([field]);
  }
  return rows;
}

/** Retain the original archive, diagrams, relationships and unedited runs.
 * Each edit uses a new XML document, so a rejected save cannot leak into a retry. */
export function officePages(content: string, path: string): OfficePage[] {
  const bytes = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
  const files = inspectArchive(bytes, () => true);
  if (Object.keys(files).some((name) => /^_xmlsignatures\//i.test(name)))
    throw new Error("Signed package");
  function change(part: string, edit: (doc: Document) => void) {
    const doc = xml(files[part]!);
    edit(doc);
    const data = strToU8(new XMLSerializer().serializeToString(doc));
    const changed = { ...files, [part]: data };
    if (part.startsWith("xl/")) {
      const book = xml(files["xl/workbook.xml"]!);
      let calc = elements(book, "calcPr")[0];
      if (!calc) {
        calc = book.createElementNS(
          book.documentElement.namespaceURI,
          "calcPr",
        );
        const next = Array.from(book.documentElement.children).find((e) =>
          [
            "oleSize",
            "customWorkbookViews",
            "pivotCaches",
            "smartTagPr",
            "smartTagTypes",
            "webPublishing",
            "fileRecoveryPr",
            "webPublishObjects",
            "extLst",
          ].includes(e.localName),
        );
        book.documentElement.insertBefore(calc, next ?? null);
      }
      calc.setAttribute("fullCalcOnLoad", "1");
      calc.setAttribute("forceFullCalc", "1");
      changed["xl/workbook.xml"] = strToU8(
        new XMLSerializer().serializeToString(book),
      );
      // Dependent cells may live on other sheets. Never export stale cached results.
      for (const key of Object.keys(changed)) {
        if (!/^xl\/worksheets\/[^/]+\.xml$/.test(key)) continue;
        const worksheet = xml(changed[key]!);
        const formulas = elements(worksheet, "f");
        if (!formulas.length) continue;
        for (const f of formulas)
          for (const cache of elements(f.parentElement!, "v")) cache.remove();
        changed[key] = strToU8(
          new XMLSerializer().serializeToString(worksheet),
        );
      }
    }
    return encode(zipSync(changed, { level: 3 }));
  }
  if (!/\.xlsx$/i.test(path)) {
    const parts = /\.docx$/i.test(path)
      ? ["word/document.xml"]
      : slideParts(files);
    if (!parts.length) throw new Error("No slides");
    if (
      files["word/settings.xml"] &&
      elements(xml(files["word/settings.xml"]), "documentProtection").some(
        (node) =>
          ["1", "true", "on"].includes(
            node.getAttribute("w:enforcement") ?? "",
          ),
      )
    )
      throw new Error("Protected document");
    return parts.map((part, i) => {
      const doc = xml(files[part]!);
      const fields = new Map<Element, OfficeField>();
      elements(doc, "p").forEach((paragraph, index) => {
        const runs = elements(paragraph, "t").filter(
          (node) =>
            node.closest("p") === paragraph ||
            (!node.closest("p") && !elements(paragraph, "p").length),
        );
        if (!runs.length) return;
        const text = runs.map((node) => node.textContent).join("");
        const editable = ![
          "fldSimple",
          "fldChar",
          "instrText",
          "fld",
          "del",
          "drawing",
          "br",
          "tab",
        ].some((name) => elements(paragraph, name).length);
        fields.set(paragraph, {
          address: String(index + 1),
          text,
          ...(editable
            ? {
                replace: (value: string) =>
                  change(part, (copy) => {
                    const nodes = elements(elements(copy, "p")[index]!, "t");
                    const chars = Array.from(value);
                    let cursor = 0;
                    nodes.forEach((node, k) => {
                      const count =
                        k === nodes.length - 1
                          ? chars.length
                          : Array.from(node.textContent ?? "").length;
                      node.textContent = chars
                        .slice(cursor, cursor + count)
                        .join("");
                      if (part.startsWith("word/"))
                        node.setAttributeNS(
                          "http://www.w3.org/XML/1998/namespace",
                          "xml:space",
                          "preserve",
                        );
                      cursor += count;
                    });
                  }),
              }
            : {}),
        });
      });
      return { title: String(i + 1), source: { doc, part, files }, rows: groupParagraphs(doc, fields) };
    });
  }

  const workbook = xml(files["xl/workbook.xml"]!);
  const relationships = elements(
    xml(files["xl/_rels/workbook.xml.rels"]!),
    "Relationship",
  );
  const sheets = XLSX.read(bytes, {
    type: "array",
    sheetRows: 10000,
    cellFormula: true,
  });
  const pages = elements(workbook, "sheet").flatMap((sheet) => {
    if (["hidden", "veryHidden"].includes(sheet.getAttribute("state") ?? ""))
      return [];
    const title = sheet.getAttribute("name")!;
    const id = Array.from(sheet.attributes).find(
      (a) => a.localName === "id",
    )?.value;
    const target = relationships
      .find((r) => r.getAttribute("Id") === id)
      ?.getAttribute("Target");
    if (!target || !sheets.Sheets[title]) return [];
    const part = target.startsWith("/") ? target.slice(1) : "xl/" + target;
    if (!files[part]) return [];
    const doc = xml(files[part]);
    const protectedSheet = elements(doc, "sheetProtection").length > 0;
    const cells = elements(doc, "c");
    const bounds = { rows: 0, columns: 0 };
    const fields = new Map<string, OfficeField>();
    for (const cell of cells) {
      const address = cell.getAttribute("r");
      if (!address || !/^[A-Z]+[0-9]+$/.test(address)) continue;
      const point = XLSX.utils.decode_cell(address);
      if (point.r >= 10000 || point.c >= 256)
        throw new Error("Use full workbook");
      bounds.rows = Math.max(bounds.rows, point.r + 1);
      bounds.columns = Math.max(bounds.columns, point.c + 1);
      const data = sheets.Sheets[title]![address] as
        | XLSX.CellObject
        | undefined;
      const expression = elements(cell, "f")[0];
      const formula = !!expression || !!data?.F;
      const numeric = (cell.getAttribute("t") ?? "n") === "n";
      const text = formula
        ? "=" + (data?.f || expression?.textContent || data?.F || "…")
        : (data?.w ?? String(data?.v ?? ""));
      const editable =
        !protectedSheet &&
        !formula &&
        !elements(cell, "r").length &&
        (numeric
          ? !data || text === String(data.v)
          : ["s", "inlineStr", "str"].includes(cell.getAttribute("t") ?? ""));
      fields.set(address, {
        address,
        text,
        styleIndex: Number(cell.getAttribute("s")),
        ...(typeof data?.v === "number" ? {number: data.v} : {}),
        ...(data?.v != null ? {display: data.w ?? String(data.v)} : {}),
        ...(editable
          ? {
              replace: (value: string) =>
                change(part, (copy) => {
                  const node = elements(copy, "c").find(
                    (c) => c.getAttribute("r") === address,
                  )!;
                  const ns = node.namespaceURI;
                  if (
                    numeric &&
                    value.trim() &&
                    Number.isFinite(Number(value))
                  ) {
                    const n = copy.createElementNS(ns, "v");
                    n.textContent = String(Number(value));
                    node.setAttribute("t", "n");
                    node.replaceChildren(n);
                  } else {
                    const inline = copy.createElementNS(ns, "is");
                    const t = copy.createElementNS(ns, "t");
                    t.setAttributeNS(
                      "http://www.w3.org/XML/1998/namespace",
                      "xml:space",
                      "preserve",
                    );
                    t.textContent = value;
                    inline.append(t);
                    node.setAttribute("t", "inlineStr");
                    node.replaceChildren(inline);
                  }
                }),
            }
          : {}),
      });
    }
    if (bounds.rows * bounds.columns > 100000)
      throw new Error("Use full workbook");
    const rows = Array.from({ length: bounds.rows }, (_, r) =>
      Array.from({ length: bounds.columns }, (_, c) => {
        const address = XLSX.utils.encode_cell({ r, c });
        return fields.get(address) ?? { address, text: "" };
      }),
    );
    return [{ title, rows, source: { doc, part, files } }];
  });
  if (!pages.length) throw new Error("No sheets");
  return pages;
}
