import { z } from "zod";
export const mcpConfigInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    url: z
      .string()
      .url()
      .max(2000)
      .refine((value) => {
        const url = new URL(value);
        return (
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          (url.protocol === "https:" ||
            (url.protocol === "http:" &&
              ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
        );
      }, "Use HTTPS or localhost HTTP, without credentials or query tokens"),
  })
  .strict();
export function parseMcpSource(source: string) {
  if (/^https?:\/\//.test(source))
    return [
      mcpConfigInput.parse({ name: new URL(source).hostname, url: source }),
    ];
  const raw = JSON.parse(source) as Record<string, unknown>;
  const inputs =
    raw.mcpServers && typeof raw.mcpServers === "object"
      ? Object.entries(raw.mcpServers).map(([name, value]) => ({
          ...(value as object),
          name,
        }))
      : [raw];
  if (!inputs.length || inputs.length > 20)
    throw new Error("Provide 1–20 MCP servers");
  return inputs.map((input) => {
    const value = input as Record<string, unknown>;
    const unsupported = Object.keys(value).filter(
      (key) => !["name", "url", "type", "transport"].includes(key),
    );
    if (
      unsupported.length ||
      [value.type, value.transport].some(
        (type) =>
          type !== undefined &&
          !["http", "streamable-http"].includes(String(type)),
      )
    )
      throw new Error(
        "This batch supports unauthenticated Streamable HTTP MCP only. command/args/env/headers/OAuth require additional configuration support; nothing was installed.",
      );
    return mcpConfigInput.parse({
      name: value.name ?? new URL(String(value.url)).hostname,
      url: value.url,
    });
  });
}
