import { AgentFileChange } from "@anypal/ui";
export default function Preview() { return <AgentFileChange value={{ files: [{ path: "src/theme.ts", before: "radius: 0", after: "radius: 16", startLine: 10 }, { path: "src/layout.ts", before: "gap: 0", after: "gap: 12", startLine: 24, reviewIsExcerpt: true }] }} />; }
