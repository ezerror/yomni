import type {
  SkillMarketEntry,
  SkillMarketSnapshot,
} from "@yomni/contracts/skills";
import { z } from "zod";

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

export async function skillMarket(
  query: string,
  signal: AbortSignal,
): Promise<SkillMarketSnapshot> {
  query = query.trim();
  signal.throwIfAborted();
  if (!query) return { entries: FEATURED_SKILLS, source: "featured" };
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
  const seen = new Set<string>();
  const entries = data.skills.flatMap((item): SkillMarketEntry[] => {
    // The current installer supports GitHub packages; well-known web sources need a separate adapter.
    if (!repository.test(item.source) || !name.test(item.name)) return [];
    const id = `${item.source}/${item.name}`;
    if (seen.has(id)) return [];
    seen.add(id);
    const existing = FEATURED_SKILLS.find((entry) => entry.id === id);
    return [
      {
        ...existing,
        id,
        name: item.name,
        repository: item.source,
        source: `${item.source}@${item.name}`,
        url: `https://skills.sh/${id}`,
        ...(item.installs !== undefined ? { installs: item.installs } : {}),
      },
    ];
  });
  signal.throwIfAborted();
  return { entries, source: "skills.sh" };
}
