import React, { useMemo, type CSSProperties } from "react";
import { utils } from "xlsx";
import { xml, type OfficePage } from "./office-archive";
import {
  all,
  attr,
  child,
  emu,
  fieldEvents,
  first,
  num,
  relatedXml,
  rgb,
  type LayoutProps,
} from "./office-layout";
import { OfficeChart } from "./OfficeChart";

const color = (e?: Element) => rgb(attr(e, "rgb"));
function styles(page: OfficePage) {
  const bytes = page.source.files["xl/styles.xml"];
  const doc = bytes ? xml(bytes) : undefined;
  const fonts = all(first(doc, "fonts"), "font"),
    fills = all(first(doc, "fills"), "fill"),
    borders = all(first(doc, "borders"), "border");
  const formats = all(first(doc, "cellXfs"), "xf").map((x) => {
    const font = fonts[num(x, "fontId")],
      fill = fills[num(x, "fillId")],
      border = borders[num(x, "borderId")];
    const a = child(x, "alignment");
    const edge = (key: string) => {
      const b = child(border, key),
        style = attr(b, "style");
      if (style && style !== "none")
        return (
          (/thick|medium|double/i.test(style) ? 2 : 1) +
          "px solid " +
          (color(child(b, "color")) ?? "#b8c2cc")
        );
    };
    const align = attr(a, "horizontal");
    return {
      color: color(child(font, "color")),
      backgroundColor: color(first(fill, "fgColor")),
      fontWeight:
        child(font, "b") && attr(child(font, "b")) !== "0" ? 700 : 400,
      fontStyle: child(font, "i") ? "italic" : undefined,
      fontSize: Math.min(96, (num(child(font, "sz"), "val", 11) * 4) / 3),
      justifyContent:
        align === "center"
          ? "center"
          : align === "right"
            ? "end"
            : align === "left"
              ? "start"
              : undefined,
      alignItems:
        attr(a, "vertical") === "top"
          ? "start"
          : attr(a, "vertical") === "center"
            ? "center"
            : "end",
      whiteSpace: attr(a, "wrapText") === "1" ? "pre-wrap" : "pre",
      borderTop: edge("top"),
      borderLeft: edge("left"),
      borderBottom: edge("bottom"),
      borderRight: edge("right"),
    } as CSSProperties;
  });
  const dxfs = all(first(doc, "dxfs"), "dxf");
  const conditions = all(page.source.doc, "conditionalFormatting")
    .slice(0, 100)
    .flatMap((cf) => {
      const range = attr(cf, "sqref");
      if (!/^[A-Z]+\d+:[A-Z]+\d+$/.test(range)) return [];
      const { s, e } = utils.decode_range(range);
      const rule = child(cf, "cfRule");
      if (
        attr(rule, "type") !== "cellIs" ||
        attr(rule, "operator") !== "lessThan"
      )
        return [];
      const fmt = dxfs[num(rule, "dxfId")];
      return [
        {
          s,
          e,
          limit: Number(child(rule, "formula")?.textContent),
          style: {
            color: color(first(fmt, "color")),
            backgroundColor: color(first(fmt, "bgColor")),
          },
        },
      ];
    });
  return { formats, conditions };
}
function positions(sizes: number[], offset: number) {
  const pos = [offset];
  for (const size of sizes) pos.push(pos.at(-1)! + size);
  return pos;
}
function geometry(page: OfficePage) {
  const { doc } = page.source;
  const widths = Array<number>(page.rows[0]?.length ?? 0).fill(75);
  const heights = Array<number>(page.rows.length).fill(20);
  for (const col of all(doc, "col"))
    widths.fill(
      attr(col, "hidden") === "1"
        ? 0
        : Math.min(1200, Math.round(num(col, "width", 10) * 7)),
      Math.max(0, num(col, "min") - 1),
      num(col, "max"),
    );
  for (const row of all(doc, "row")) {
    const r = num(row, "r") - 1;
    if (r >= 0 && r < heights.length)
      heights[r] =
        attr(row, "hidden") === "1"
          ? 0
          : Math.min(600, (num(row, "ht", 15) * 4) / 3);
  }
  const x = positions(widths, 40),
    y = positions(heights, 24);
  const spans = new Map<string, { c: number; r: number }>();
  const hidden = new Set<string>();
  let remaining = 100000;
  for (const node of all(doc, "mergeCell")) {
    const ref = attr(node, "ref");
    if (!/^[A-Z]+\d+:[A-Z]+\d+$/.test(ref)) continue;
    const { s, e } = utils.decode_range(ref);
    if (
      e.c >= widths.length ||
      e.r >= heights.length ||
      s.c < 0 ||
      s.r < 0 ||
      s.c > e.c ||
      s.r > e.r
    )
      continue;
    if ((remaining -= (e.c - s.c + 1) * (e.r - s.r + 1)) < 0) break;
    spans.set(utils.encode_cell(s), e);
    for (let c = s.c; c <= e.c; c++)
      for (let r = s.r; r <= e.r; r++)
        if (c !== s.c || r !== s.r) hidden.add(utils.encode_cell({ r, c }));
  }
  const drawing = relatedXml(page.source, first(doc, "drawing"));
  const charts = [
    ...all(drawing?.doc, "twoCellAnchor"),
    ...all(drawing?.doc, "oneCellAnchor"),
  ]
    .slice(0, 64)
    .map((anchor, i) => {
      const locate = (name: string) => {
        const node = child(anchor, name);
        const get = (key: string) => Number(child(node, key)?.textContent ?? 0);
        return {
          x:
            (x[get("col")] ?? x.at(-1)! + (get("col") - widths.length) * 75) +
            emu(get("colOff")),
          y:
            (y[get("row")] ?? y.at(-1)! + (get("row") - heights.length) * 20) +
            emu(get("rowOff")),
        };
      };
      const start = locate("from"),
        end = locate("to");
      const node = first(anchor, "chart"),
        width = child(anchor, "to")
          ? end.x - start.x
          : emu(num(child(anchor, "ext"), "cx")),
        height = child(anchor, "to")
          ? end.y - start.y
          : emu(num(child(anchor, "ext"), "cy"));
      if (
        !drawing ||
        !node ||
        !(
          start.x >= 0 &&
          start.x < 20000 &&
          start.y >= 0 &&
          start.y < 300000
        ) ||
        !(width >= 60 && width < 6000 && height >= 50 && height < 6000)
      )
        return;
      return {
        i,
        node,
        width,
        height,
        left: start.x,
        top: start.y,
        source: drawing,
      };
    });
  return {
    x,
    y,
    widths,
    heights,
    hidden,
    spans,
    charts,
    grid: attr(first(doc, "sheetView"), "showGridLines") !== "0",
    ...styles(page),
  };
}
export function SheetLayout(props: LayoutProps) {
  const { page, tr } = props;
  const {
    x,
    y,
    widths,
    heights,
    hidden,
    spans,
    charts,
    formats,
    conditions,
    grid,
  } = useMemo(() => geometry(page), [page]);
  const stale = page.rows.some((row) =>
    row.some((f) => f.text.startsWith("=") && f.display === undefined),
  );
  return (
    <div
      className="office-grid"
      data-lines={grid}
      style={{
        width: Math.max(
          x.at(-1)!,
          ...charts.map((c) => (c ? c.left + c.width : 0)),
        ),
        height: Math.max(
          y.at(-1)!,
          ...charts.map((c) => (c ? c.top + c.height : 0)),
        ),
      }}
    >
      {widths.map((width, c) => (
        <div
          className="office-heading"
          key={c}
          style={{ top: 0, left: x[c], width, height: 24 }}
        >
          {utils.encode_col(c)}
        </div>
      ))}
      {page.rows.map((row, r) => (
        <React.Fragment key={r}>
          <div
            className="office-heading"
            style={{ top: y[r], left: 0, width: 40, height: heights[r] }}
          >
            {r + 1}
          </div>
          {row.map((field, c) => {
            if (hidden.has(field.address) || !widths[c] || !heights[r])
              return null;
            const end = spans.get(field.address) ?? { r, c };
            const style = formats[field.styleIndex ?? 0];
            const condition = conditions.find(
              ({ s, e, limit }) =>
                r >= s.r &&
                r <= e.r &&
                c >= s.c &&
                c <= e.c &&
                field.number !== undefined &&
                field.number < limit,
            );
            return (
              <div
                key={c}
                className="office-cell"
                {...fieldEvents(field, props)}
                style={{
                  ...style,
                  justifyContent:
                    style?.justifyContent ??
                    (field.number !== undefined ? "end" : "start"),
                  ...condition?.style,
                  left: x[c],
                  top: y[r],
                  width: x[end.c + 1] - x[c],
                  height: y[end.r + 1] - y[r],
                }}
              >
                {field.display ?? field.text}
              </div>
            );
          })}
        </React.Fragment>
      ))}
      {charts.map(
        (chart) =>
          chart && (
            <div
              key={chart.i}
              style={{
                position: "absolute",
                left: chart.left,
                top: chart.top,
                width: chart.width,
                height: chart.height,
              }}
            >
              {stale ? (
                <div className="office-chart-missing">
                  {tr(
                    "Recalculate in Excel to update the chart",
                    "请在 Excel 中重新计算以更新图表",
                  )}
                </div>
              ) : (
                <OfficeChart
                  {...chart}
                  unavailable={tr(
                    "Open in Excel to see this chart",
                    "请在 Excel 查看此图表",
                  )}
                />
              )}
            </div>
          ),
      )}
    </div>
  );
}
