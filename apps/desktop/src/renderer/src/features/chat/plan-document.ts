/** Only a completed, explicitly delimited plan can be offered for implementation. */
export function extractProposedPlan(content: string): string | undefined {
  return (
    /<proposed_plan>\s*([\s\S]*?)\s*<\/proposed_plan>/i
      .exec(content)?.[1]
      ?.trim() || undefined
  );
}

export function planDocumentTitle(content: string, fallback: string): string {
  return (
    /^#{1,2}\s+(.+)$/m.exec(content)?.[1]?.trim().slice(0, 100) || fallback
  );
}
