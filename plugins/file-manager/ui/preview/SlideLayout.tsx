import React from "react";
import { xml, type OfficePage } from "./office-archive";
import {
  all,
  attr,
  child,
  emu,
  fieldEvents,
  fill,
  first,
  num,
  picture,
  type LayoutProps,
} from "./office-layout";
import { OfficeChart } from "./OfficeChart";
export function slideSize(page: OfficePage) {
  const s = first(xml(page.source.files["ppt/presentation.xml"]!), "sldSz");
  return {
    width: emu(num(s, "cx", 12192000)),
    height: emu(num(s, "cy", 6858000)),
  };
}
export function SlideLayout(props: LayoutProps) {
  const { page, tr } = props;
  const { doc } = page.source;
  const fields = new Map(page.rows.flat().map((f) => [f.address, f]));
  const paragraphs = new Map(
    all(doc, "p").map((p, i) => [p, fields.get(String(i + 1))]),
  );
  function text(container: Element) {
    return all(container, "p").map((p, i) => {
      const align = attr(child(p, "pPr"), "algn");
      return (
        <div
          key={i}
          {...fieldEvents(paragraphs.get(p), props)}
          style={{
            textAlign:
              align === "ctr" ? "center" : align === "r" ? "right" : "left",
          }}
        >
          {Array.from(p.children).map((r, k) => {
            if (r.localName === "br") return <br key={k} />;
            if (!child(r, "t")) return null;
            const style = child(r, "rPr");
            return (
              <span
                key={k}
                style={{
                  fontSize: num(style, "sz", 1600) / 75,
                  color: fill(style),
                  fontWeight: attr(style, "b") === "1" ? 700 : 400,
                  fontStyle: attr(style, "i") === "1" ? "italic" : undefined,
                  letterSpacing: num(style, "spc") / 75,
                }}
              >
                {child(r, "t")?.textContent}
              </span>
            );
          })}
        </div>
      );
    });
  }
  function table(t: Element) {
    return (
      <table>
        <colgroup>
          {all(t, "gridCol").map((e, i) => (
            <col key={i} style={{ width: emu(num(e, "w")) }} />
          ))}
        </colgroup>
        <tbody>
          {all(t, "tr").map((row, i) => (
            <tr key={i} style={{ height: emu(num(row, "h")) }}>
              {all(row, "tc").map((cell, j) => {
                const style = child(cell, "tcPr");
                return (
                  <td
                    key={j}
                    style={{
                      backgroundColor: fill(style),
                      paddingLeft: emu(num(style, "marL", 45000)),
                      paddingRight: emu(num(style, "marR", 45000)),
                    }}
                  >
                    {text(cell)}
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
      className="office-canvas"
      style={{
        ...slideSize(page),
        backgroundColor: fill(first(doc, "bgPr")) ?? "white",
      }}
    >
      {Array.from(first(doc, "spTree")!.children).map((shape, i) => {
        const pr = child(shape, "spPr"),
          xfrm = child(pr, "xfrm") ?? child(shape, "xfrm");
        if (!xfrm) return null;
        const off = child(xfrm, "off"),
          ext = child(xfrm, "ext");
        const width = emu(num(ext, "cx")),
          height = emu(num(ext, "cy"));
        const chart = first(shape, "chart"),
          tbl = first(shape, "tbl"),
          src = picture(page.source, first(shape, "blip"));
        const body = first(shape, "bodyPr"),
          anchor = attr(body, "anchor");
        const type = attr(child(pr, "prstGeom"), "prst");
        const line = child(pr, "ln");
        return (
          <div
            key={i}
            className="office-shape"
            style={{
              position: "absolute",
              left: emu(num(off, "x")),
              top: emu(num(off, "y")),
              width,
              height,
              backgroundColor: fill(pr),
              justifyContent:
                anchor === "ctr" ? "center" : anchor === "b" ? "end" : "start",
              transform: "rotate(" + num(xfrm, "rot") / 60000 + "deg)",
              borderRadius:
                type === "ellipse" ? "50%" : type === "roundRect" ? 10 : 0,
              padding:
                body && !tbl
                  ? ["tIns", "rIns", "bIns", "lIns"]
                      .map((k) => emu(num(body, k)) + "px")
                      .join(" ")
                  : 0,
              border: fill(line)
                ? Math.max(1, emu(num(line, "w"))) + "px solid " + fill(line)
                : undefined,
            }}
          >
            {chart ? (
              <OfficeChart
                source={page.source}
                node={chart}
                width={width}
                height={height}
                unavailable={tr(
                  "Open in PowerPoint to see this chart",
                  "请在 PowerPoint 中查看此图表",
                )}
              />
            ) : tbl ? (
              table(tbl)
            ) : src ? (
              <img src={src} width={width} height={height} alt="" />
            ) : (
              text(shape)
            )}
          </div>
        );
      })}
    </div>
  );
}
