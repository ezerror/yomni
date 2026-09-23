import type { WebPageCommand } from "@modera/contracts";
import { z } from "zod";
const domainSchema = z
  .string()
  .min(1)
  .max(253)
  .regex(/^\.?[a-zA-Z0-9.-]+$/);
/** Only called after PageAutomation resolves the plugin-owned page and conversation. */
export async function browserCookies(
  cookies: Electron.Cookies,
  command: Extract<WebPageCommand, { type: "cookies" | "cookieDelete" }>,
) {
  const domain =
    command.domain === undefined
      ? undefined
      : domainSchema.parse(command.domain);
  if (command.type === "cookieDelete") {
    const name = z.string().min(1).max(1024).parse(command.name);
    const matched = (await cookies.get({ name, domain: domain! })).filter(
      (c) => c.domain?.replace(/^\./, "") === domain!.replace(/^\./, ""),
    );
    for (const cookie of matched) {
      const url = `${cookie.secure ? "https" : "http"}://${cookie.domain!.replace(/^\./, "")}${cookie.path || "/"}`;
      await cookies.remove(url, cookie.name);
    }
    return { deleted: matched.length, name, domain };
  }
  const showValues = z.boolean().parse(command.showValues ?? false);
  const offset = z
    .number()
    .int()
    .min(0)
    .max(100000)
    .parse(command.offset ?? 0);
  const limit = z
    .number()
    .int()
    .min(1)
    .max(50)
    .parse(command.limit ?? 20);
  const all = (await cookies.get(domain ? { domain } : {})).sort((a, b) =>
    `${a.domain}/${a.path}/${a.name}`.localeCompare(
      `${b.domain}/${b.path}/${b.name}`,
    ),
  );
  let size = 0;
  const rows = [];
  for (const cookie of all.slice(offset, offset + limit)) {
    const row = { ...cookie, value: showValues ? cookie.value : "••••" };
    const length = JSON.stringify(row).length;
    if (size + length > 18000) break;
    rows.push(row);
    size += length;
  }
  return {
    cookies: rows,
    total: all.length,
    masked: !showValues,
    nextOffset: offset + rows.length < all.length ? offset + rows.length : null,
  };
}
