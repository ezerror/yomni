import type {
  SkillMarketEntry,
  SkillMarketSnapshot,
} from "@yomni/contracts/skills";
import { z } from "zod";

const pageSize = 50;
const coordinate = /^[A-Za-z0-9_.-]{1,200}$/;
const downloadEndpoint = "https://api.skillhub.cn/api/v1/download";

/** Identify downloads by their catalog coordinates, independent of query order. */
export function skillHubDownloadSource(source: string | undefined) {
  if (!source) return undefined;
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return undefined;
  }
  if (`${url.origin}${url.pathname}` !== downloadEndpoint) return undefined;
  const slugs = url.searchParams.getAll("slug");
  const namespaces = url.searchParams.getAll("namespace");
  const slug = slugs[0];
  const namespace = namespaces[0];
  if (
    slugs.length !== 1 ||
    !slug ||
    !coordinate.test(slug) ||
    namespaces.length > 1 ||
    (namespace && !coordinate.test(namespace))
  )
    return undefined;
  return { slug, key: namespace ? `${namespace}/${slug}` : slug };
}

const responseSchema = z.object({
  code: z.literal(0),
  data: z.object({
    skills: z
      .array(
        z.object({
          slug: z.string(),
          name: z.string(),
          description: z.string().nullish(),
          description_zh: z.string().nullish(),
          installs: z.number().nonnegative().nullish(),
          downloads: z.number().nonnegative().nullish(),
          stars: z.number().nonnegative().nullish(),
          iconUrl: z.string().nullish(),
          ownerName: z.string().nullish(),
          publisher: z.object({ name: z.string() }).nullish(),
          namespace: z
            .object({
              handle: z.string(),
              publicSlug: z.string().optional(),
              displayName: z.string().optional(),
            })
            .nullish(),
        }),
      )
      .max(200),
    total: z.number().int().nonnegative(),
  }),
});

/** SkillHub's own catalog and ZIP endpoint; no GitHub download is substituted. */
export async function skillhubMarket(
  query: string,
  signal: AbortSignal,
  page: number,
): Promise<SkillMarketSnapshot> {
  const url = new URL("https://api.skillhub.cn/api/skills");
  url.searchParams.set("page", String(page + 1));
  url.searchParams.set("pageSize", String(pageSize));
  url.searchParams.set("sortBy", "score");
  url.searchParams.set("order", "desc");
  if (query) url.searchParams.set("keyword", query);
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    headers: { Accept: "application/json" },
  });
  if (!response.ok)
    throw new Error("SkillHub directory unavailable; retry later");
  const { data } = responseSchema.parse(await response.json());
  signal.throwIfAborted();
  const seen = new Set<string>();
  const entries = data.skills.flatMap((item): SkillMarketEntry[] => {
    const slug = item.namespace?.publicSlug ?? item.slug;
    const namespace = item.namespace?.handle;
    if (!coordinate.test(slug) || (namespace && !coordinate.test(namespace)))
      return [];
    const path = namespace ? `${namespace}/${slug}` : slug;
    const id = `skillhub:${path}`;
    if (seen.has(id)) return [];
    seen.add(id);
    const download = new URL(downloadEndpoint);
    download.searchParams.set("slug", slug);
    if (namespace) download.searchParams.set("namespace", namespace);
    return [
      {
        id,
        name: item.name,
        repository:
          item.publisher?.name ||
          item.namespace?.displayName ||
          item.ownerName ||
          "SkillHub",
        source: download.href,
        url: `https://www.skillhub.cn/skills/${path}`,
        ...(item.description ? { description: item.description } : {}),
        ...(item.description_zh
          ? { locales: { zh: { description: item.description_zh } } }
          : {}),
        ...(item.installs != null ? { installs: item.installs } : {}),
        ...(item.downloads != null ? { downloads: item.downloads } : {}),
        ...(item.stars != null ? { stars: item.stars } : {}),
        ...(item.iconUrl && /^https?:\/\//i.test(item.iconUrl)
          ? { iconUrl: item.iconUrl }
          : {}),
      },
    ];
  });
  return {
    entries,
    source: "skillhub",
    ...((page + 1) * pageSize < data.total ? { nextPage: page + 1 } : {}),
  };
}
