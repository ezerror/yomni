import type {
  SkillMarketEntry,
  SkillMarketSnapshot,
  SkillMarketSource,
} from "@yomni/contracts/skills";
import { z } from "zod";
import { skillhubMarket } from "./market-skillhub";

const featured = (
  repository: string,
  name: string,
  description: string,
  chinese: string,
): SkillMarketEntry => ({
  id: `${repository}/${name}`,
  name,
  description,
  locales: { zh: { description: chinese } },
  repository,
  repositoryUrl: `https://github.com/${repository}`,
  iconUrl: `https://github.com/${repository.split("/")[0]}.png?size=80`,
  source: `${repository}@${name}`,
  url: `https://skills.sh/${repository}/${name}`,
});

/** An offline browsing seed. All packages still come from their original repository. */
export const FEATURED_SKILLS: readonly SkillMarketEntry[] = [
  featured(
    "anthropics/skills",
    "pdf",
    "Read, create and edit PDF documents.",
    "读取、创建和编辑 PDF 文档。",
  ),
  featured(
    "anthropics/skills",
    "docx",
    "Create and edit Word documents.",
    "创建和编辑 Word 文档。",
  ),
  featured(
    "anthropics/skills",
    "xlsx",
    "Work with spreadsheets, formulas and charts.",
    "处理电子表格、公式和图表。",
  ),
  featured(
    "anthropics/skills",
    "pptx",
    "Create and edit presentation slides.",
    "创建和编辑演示文稿。",
  ),
  featured(
    "vercel-labs/agent-skills",
    "vercel-react-best-practices",
    "Improve React and Next.js performance.",
    "改进 React 和 Next.js 的性能。",
  ),
  featured(
    "vercel-labs/agent-skills",
    "web-design-guidelines",
    "Review interfaces for design and accessibility.",
    "审查界面设计和可访问性。",
  ),
];

const repository = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const name = /^[A-Za-z0-9_.-]{1,120}$/;
const responseSchema = z.object({
  skills: z
    .array(
      z.object({
        id: z.string(),
        source: z.string(),
        name: z.string(),
        installs: z.number().nonnegative().optional(),
      }),
    )
    .max(200),
});
const browseSchema = z.object({
  skills: z
    .array(
      z.object({
        source: z.string(),
        skillId: z.string(),
        name: z.string(),
        installs: z.number().nonnegative().optional(),
      }),
    )
    .max(200),
  hasMore: z.boolean(),
});

function mapEntries(
  items: readonly {
    source: string;
    name: string;
    skillId?: string | undefined;
    installs?: number | undefined;
  }[],
): SkillMarketEntry[] {
  const seen = new Set<string>();
  return items.flatMap((item): SkillMarketEntry[] => {
    const slug = item.skillId ?? item.name;
    // The current installer supports GitHub packages; well-known web sources need a separate adapter.
    if (!repository.test(item.source) || !name.test(slug)) return [];
    const id = `${item.source}/${slug}`;
    if (seen.has(id)) return [];
    seen.add(id);
    const existing = FEATURED_SKILLS.find((entry) => entry.id === id);
    return [
      {
        ...existing,
        id,
        name: item.name,
        repository: item.source,
        repositoryUrl: `https://github.com/${item.source}`,
        iconUrl: `https://github.com/${item.source.split("/")[0]}.png?size=80`,
        source: `${item.source}@${slug}`,
        url: `https://skills.sh/${id}`,
        ...(item.installs !== undefined ? { installs: item.installs } : {}),
      },
    ];
  });
}

export async function skillMarket(
  query: string,
  signal: AbortSignal,
  page?: number,
  market: SkillMarketSource = "skills.sh",
): Promise<SkillMarketSnapshot> {
  query = query.trim();
  signal.throwIfAborted();
  if (market === "skillhub" && (query || page !== undefined)) {
    try {
      return await skillhubMarket(query, signal, page ?? 0);
    } catch (error) {
      signal.throwIfAborted();
      if (query || page !== 0) throw error;
      console.warn(
        "SkillHub directory request failed",
        error instanceof Error ? error.message : String(error),
      );
      return { entries: FEATURED_SKILLS, source: "featured" };
    }
  }
  if (!query) {
    if (page === undefined)
      return { entries: FEATURED_SKILLS, source: "featured" };
    try {
      const response = await fetch(
        `https://skills.sh/api/skills/all-time/${page}`,
        {
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          headers: { Accept: "application/json" },
        },
      );
      if (!response.ok)
        throw new Error("Skill directory unavailable; retry later");
      const data = browseSchema.parse(await response.json());
      const entries = mapEntries(data.skills);
      const merged =
        page === 0
          ? [
              ...entries,
              ...FEATURED_SKILLS.filter(
                (item) => !entries.some((entry) => entry.id === item.id),
              ),
            ]
          : entries;
      signal.throwIfAborted();
      return {
        entries: merged,
        source: "skills.sh",
        ...(data.hasMore ? { nextPage: page + 1 } : {}),
      };
    } catch (error) {
      signal.throwIfAborted();
      if (page !== 0) throw error;
      console.warn(
        "Skills.sh directory request failed",
        error instanceof Error ? error.message : String(error),
      );
      return { entries: FEATURED_SKILLS, source: "featured" };
    }
  }
  const url = new URL("https://skills.sh/api/search");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "50");
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    headers: { Accept: "application/json" },
  });
  if (!response.ok)
    throw new Error(
      "Skill search unavailable; retry or browse featured skills",
    );
  const data = responseSchema.parse(await response.json());
  const entries = mapEntries(data.skills);
  signal.throwIfAborted();
  return { entries, source: "skills.sh" };
}
