// A valid PNG from the isolated renderer. Exercise agents that omit base64 padding.
export function localHistoryChart(page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 288;
    canvas.height = 112;
    const g = canvas.getContext("2d");
    g.fillStyle = "#f1f5f9";
    g.fillRect(0, 0, 288, 112);
    g.fillStyle = "#172033";
    g.font = "600 13px sans-serif";
    g.fillText("Weekly activity", 16, 23);
    g.fillStyle = "#146960";
    for (const [i, h] of [24, 48, 32, 41, 59, 53, 29].entries())
      g.fillRect(16 + 37 * i, 96 - h, 26, h);
    for (let i = 0; i < 32; i++) {
      g.fillRect(271, 96 - i, 1, 1);
      const encoded = canvas.toDataURL().split(",")[1];
      if (encoded.endsWith("=")) return encoded;
    }
    throw new Error("Could not generate padded PNG");
  });
}
