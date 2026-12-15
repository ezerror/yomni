import React, { type CSSProperties } from "react";
import {
  all,
  attr,
  child,
  emu,
  fieldEvents,
  first,
  num,
  picture,
  rgb,
  type LayoutProps,
} from "./office-layout";

const val = (e?: Element, name = "val") => attr(e, "w:" + name);
const twips = (e?: Element, name = "val", fallback = 0) =>
  num(e, "w:" + name, fallback) / 15;
const edges = ["top", "right", "bottom", "left"];
const inset = (e?: Element, fallback = 0) =>
  edges.map((k) => twips(child(e, k), "w", fallback) + "px").join(" ");
function border(e?: Element) {
  if (!e || ["none", "nil"].includes(val(e))) return;
  return (
    Math.max(1, num(e, "w:sz") / 6) +
    "px solid " +
    (rgb(val(e, "color")) ?? "#bbb")
  );
}
const flag = (e?: Element) => !!e && !["false", "0", "off"].includes(val(e));
export function wordWidth(page: LayoutProps["page"]) {
  return Math.max(
    240,
    Math.min(3000, twips(first(page.source.doc, "pgSz"), "w", 11906)),
  );
}
export function WordLayout(props: LayoutProps) {
  const { page } = props;
  const { doc } = page.source;
  const margins = first(doc, "pgMar");
  const fields = new Map(page.rows.flat().map((f) => [f.address, f]));
  const paragraphs = new Map(
    all(doc, "p").map((p, i) => [p, fields.get(String(i + 1))]),
  );
  function para(p: Element, i: number) {
    const pr = child(p, "pPr"),
      spacing = child(pr, "spacing"),
      align = val(child(pr, "jc"));
    const heading = val(child(pr, "pStyle")).match(/^(Title|Heading)(\d*)/i);
    const rule = val(spacing, "lineRule");
    return (
      <div
        key={i}
        {...fieldEvents(paragraphs.get(p), props)}
        style={{
          fontSize: heading
            ? Math.max(17, 27 - Number(heading[2]) * 2)
            : undefined,
          fontWeight: heading ? 600 : undefined,
          textAlign:
            align === "center"
              ? "center"
              : align === "right"
                ? "right"
                : "left",
          marginTop: twips(spacing, "before"),
          marginBottom: twips(spacing, "after"),
          borderBottom: border(child(child(pr, "pBdr"), "bottom")),
          lineHeight:
            rule === "exact"
              ? twips(spacing, "line") + "px"
              : (num(spacing, "w:line", 240) / 240) * 1.23,
        }}
      >
        {all(p, "r").map((r, k) => {
          const style = child(r, "rPr");
          const tab = child(r, "tab") && val(first(pr, "tab")) === "right";
          return (
            <span
              key={k}
              style={{
                float: tab ? "right" : undefined,
                color: rgb(val(child(style, "color"))),
                fontSize: child(style, "sz")
                  ? (num(child(style, "sz"), "w:val") * 2) / 3
                  : undefined,
                letterSpacing: twips(child(style, "spacing")) || undefined,
                fontWeight: flag(child(style, "b")) ? 700 : undefined,
                fontStyle: flag(child(style, "i")) ? "italic" : undefined,
                textDecoration: flag(child(style, "u"))
                  ? "underline"
                  : undefined,
              }}
            >
              {Array.from(r.children).map((item, j) => {
                if (item.localName === "t") return item.textContent;
                if (item.localName === "br") return <br key={j} />;
                if (item.localName === "tab" && !tab) return "\t";
                if (item.localName === "drawing") {
                  const src = picture(page.source, first(item, "blip"));
                  if (src)
                    return (
                      <img
                        key={j}
                        src={src}
                        alt=""
                        style={{
                          maxWidth: "100%",
                          width:
                            emu(num(first(item, "extent"), "cx")) || undefined,
                        }}
                      />
                    );
                }
                return null;
              })}
            </span>
          );
        })}
        {!p.textContent && "\u00a0"}
      </div>
    );
  }
  function table(t: Element, i: number) {
    const cols = all(child(t, "tblGrid"), "gridCol").map((c) => twips(c, "w"));
    const total = cols.reduce((a, b) => a + b, 0);
    return (
      <table key={i}>
        <colgroup>
          {cols.map((w, j) => (
            <col
              key={j}
              style={{ width: total ? (w * 100) / total + "%" : undefined }}
            />
          ))}
        </colgroup>
        <tbody>
          {Array.from(t.children)
            .filter((r) => r.localName === "tr")
            .map((row, j) => (
              <tr
                key={j}
                style={{ height: twips(first(row, "trHeight")) || undefined }}
              >
                {Array.from(row.children)
                  .filter((c) => c.localName === "tc")
                  .map((cell, k) => {
                    const pr = child(cell, "tcPr"),
                      lines = child(pr, "tcBorders");
                    const styles: CSSProperties = {
                      backgroundColor: rgb(val(child(pr, "shd"), "fill")),
                      padding: inset(child(pr, "tcMar"), 35),
                      verticalAlign:
                        val(child(pr, "vAlign")) === "center"
                          ? "middle"
                          : "top",
                      borderTop: border(child(lines, "top")),
                      borderRight: border(child(lines, "right")),
                      borderBottom: border(child(lines, "bottom")),
                      borderLeft: border(child(lines, "left")),
                    };
                    return (
                      <td
                        key={k}
                        colSpan={num(child(pr, "gridSpan"), "w:val", 1)}
                        style={styles}
                      >
                        {all(cell, "p").map(para)}
                      </td>
                    );
                  })}
              </tr>
            ))}
        </tbody>
      </table>
    );
  }
  return (
    <div
      className="office-paper"
      style={{
        width: wordWidth(page),
        minHeight: twips(first(doc, "pgSz"), "h", 16838),
        padding: edges.map((k) => twips(margins, k, 900) + "px").join(" "),
      }}
    >
      {Array.from(first(doc, "body")!.children).map((e, i) =>
        e.localName === "p"
          ? para(e, i)
          : e.localName === "tbl"
            ? table(e, i)
            : null,
      )}
    </div>
  );
}
