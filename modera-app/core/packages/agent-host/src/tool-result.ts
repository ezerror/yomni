/** Keep small results exact. Oversized results become explicitly partial, valid JSON. */
export function serializeToolResult(
  value: unknown,
  limit = 24_000,
  utf8 = false,
): string {
  const size = (value: string) =>
    utf8 ? Buffer.byteLength(value, "utf8") : value.length;
  const text = JSON.stringify(value) ?? "null";
  if (size(text) <= limit) return text;
  let previewBudget = Math.floor(limit / 2);
  const parsed = JSON.parse(text);
  const render = () =>
    JSON.stringify({
      truncated: true,
      originalCharacters: text.length,
      preview: project(parsed, previewBudget, 0),
      message:
        "Partial result preview: arrays and strings may be shortened. Do not treat it as complete. Narrow the query or use the tool's pagination to retrieve the needed data.",
    });
  let result = render();
  while (utf8 && size(result) > limit && previewBudget > 32) {
    previewBudget = Math.floor(previewBudget * 0.75);
    result = render();
  }
  // Escaping or unusually long keys must not defeat the transport bound.
  return size(result) <= limit
    ? result
    : JSON.stringify({
        truncated: true,
        originalCharacters: text.length,
        message:
          "Result cannot fit. Narrow the query or request a smaller page.",
      });
}

function project(value: unknown, budget: number, depth: number): unknown {
  if (budget < 32 || depth > 8) return "[omitted]";
  if (typeof value === "string") {
    if (JSON.stringify(value).length <= budget) return value;
    const render = (take: number) =>
      `${value.slice(0, take)}\n[... omitted ...]\n${value.slice(-take || value.length)}`;
    let low = 0,
      high = Math.floor(value.length / 2);
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (JSON.stringify(render(mid)).length <= budget) low = mid;
      else high = mid - 1;
    }
    return render(low);
  }
  if (Array.isArray(value)) {
    const count = Math.min(
      value.length,
      20,
      Math.max(1, Math.floor(budget / 160)),
    );
    return value
      .slice(0, count)
      .map((item) =>
        project(item, Math.floor(budget / (count + 1)), depth + 1),
      );
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    // Scalar metadata (paths, exit codes, counts, pagination) precedes bulk content.
    entries.sort(
      (a, b) =>
        Number(isSmall(b[1])) - Number(isSmall(a[1])) ||
        (isSmall(a[1]) && isSmall(b[1])
          ? JSON.stringify(a[1]).length - JSON.stringify(b[1]).length
          : 0),
    );
    const output: Record<string, unknown> = Object.create(null);
    let remaining = budget;
    for (let index = 0; index < Math.min(entries.length, 40); index++) {
      const [key, item] = entries[index]!;
      const keyCost = JSON.stringify(key).length + 2;
      if (remaining - keyCost < 64) break;
      const allowance = isSmall(item)
        ? Math.min(512, remaining - keyCost)
        : Math.floor(
            (remaining - keyCost) / Math.min(4, entries.length - index),
          );
      output[key] = project(item, allowance, depth + 1);
      remaining -= JSON.stringify(output[key]).length + keyCost;
    }
    return output;
  }
  return value;
}

function isSmall(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    (typeof value === "string" && value.length <= 200)
  );
}
