import { createHash } from "node:crypto";
import { z } from "zod";
import type { CanvasDocument, CanvasGraph, CanvasNode, CanvasPreview } from "./types";

export const selectionSchema = z.object({ profileId: z.string().min(1).max(200), model: z.string().min(1).max(200), reasoningEffort: z.enum(["none", "minimal", "low", "medium", "high", "xhigh"]), cliReasoning: z.string().max(200).optional() }).strict();
export const nodeSchema = z.object({
  id: z.string().min(1).max(200), kind: z.enum(["question", "note", "material"]), title: z.string().trim().min(1).max(200).refine(value => !/[\r\n]/.test(value)),
  body: z.string().max(40000), answer: z.string().max(100000),
  position: z.object({ x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).strict(),
  collapsed: z.boolean(), excluded: z.boolean(), roleId: z.string().max(200), selection: selectionSchema.optional(), generatedHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  answerTruncated: z.boolean().optional(),
  origin: z.object({ sessionId: z.string().max(200), messageIds: z.array(z.string().max(200)).max(1000), revision: z.string().max(200), missingAttachments: z.array(z.string().max(200)).max(100).optional() }).strict().optional(),
}).strict();
export const graphSchema = z.object({ nodes: z.array(nodeSchema).max(1000), edges: z.array(z.object({
  id: z.string().min(1).max(200), source: z.string().min(1).max(200), target: z.string().min(1).max(200), kind: z.enum(["structure", "reference"]),
  depth: z.enum(["node", "full"]), order: z.number().int().min(0).max(10000), excluded: z.boolean(),
}).strict()).max(4000) }).strict();
export const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function validateGraph(raw: unknown): CanvasGraph {
  const graph = graphSchema.parse(raw);
  const ids = new Set(graph.nodes.map(node => node.id));
  if (ids.size !== graph.nodes.length || new Set(graph.edges.map(edge => edge.id)).size !== graph.edges.length) throw new Error("Duplicate graph identity");
  const links = new Set<string>();
  for (const edge of graph.edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target) || edge.source === edge.target) throw new Error("Invalid edge endpoint");
    const key = `${edge.source}:${edge.target}:${edge.kind}`;
    if (links.has(key)) throw new Error("Duplicate graph connection");
    links.add(key);
  }
  const visiting = new Set<string>(), visited = new Set<string>();
  const visit = (id: string) => {
    if (visiting.has(id)) throw new Error("Structural cycle is not allowed");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const edge of graph.edges.filter(edge => edge.target === id && edge.kind === "structure")) visit(edge.source);
    visiting.delete(id); visited.add(id);
  };
  for (const id of ids) visit(id);
  return graph;
}

export function compileGraph(graph: CanvasGraph, nodeId: string): CanvasPreview {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const target = nodes.get(nodeId);
  if (!target || target.kind !== "question") throw new Error("Select a question node");
  const ancestors: CanvasNode[] = [], visited = new Set<string>();
  const incoming = (id: string, kind: "structure" | "reference") => graph.edges.filter(edge => edge.target === id && edge.kind === kind && !edge.excluded).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const walk = (id: string, output: CanvasNode[], seen: Set<string>) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const edge of incoming(id, "structure")) walk(edge.source, output, seen);
    const node = nodes.get(id);
    if (!node) throw new Error("Missing context source");
    output.push(node);
  };
  for (const edge of incoming(nodeId, "structure")) walk(edge.source, ancestors, visited);
  const references: CanvasNode[] = [], quoted = new Set(visited).add(nodeId);
  for (const node of [...ancestors, target]) for (const edge of incoming(node.id, "reference")) {
    const chain: CanvasNode[] = [];
    if (edge.depth === "full") walk(edge.source, chain, new Set());
    else chain.push(nodes.get(edge.source)!);
    for (const reference of chain) if (!quoted.has(reference.id)) { quoted.add(reference.id); references.push(reference); }
  }
  const source = (node: CanvasNode, reference = false) => ({ id: node.id, title: node.title,
    kind: node.kind !== "question" ? "material" as const : reference ? "reference" as const : "conversation" as const,
    text: node.kind === "question" ? `Question: ${node.body || node.title}\nAnswer: ${node.answer}` : node.body,
  });
  const included = (node: CanvasNode) => !node.excluded;
  const sources = [
    ...ancestors.filter(node => node.kind !== "question" && included(node)).map(node => source(node)),
    ...references.filter(included).map(node => source(node, true)),
    ...ancestors.filter(node => node.kind === "question" && included(node)).map(node => source(node)),
  ];
  const prompt = target.body.trim() || target.title;
  const semanticHash = hash({ prompt, sources });
  const warnings: string[] = [];
  if (sources.length > 200) warnings.push("Selected context exceeds the 200-source input limit");
  const allSources = [...ancestors, ...references].filter(included);
  for (const node of allSources) {
    if (node.kind === "question" && !node.answer) warnings.push(`No answer: ${node.title}`);
    if (node.answerTruncated) warnings.push(`Answer truncated: ${node.title}; regenerate or select a complete excerpt`);
    if (node.origin?.missingAttachments?.length) warnings.push(`Attachment content unavailable: ${node.title}`);
  }
  if (target.origin?.missingAttachments?.length) warnings.push(`Attachment content unavailable: ${target.title}`);
  if (sources.some(item => item.text.length > 40000)) warnings.push("A source exceeds the 40000-character input limit");
  const inputSize = prompt.length + sources.reduce((size, item) => size + item.text.length + item.title.length + item.text.split("\n").length * 2 + 40, 100);
  if (inputSize > 100000) warnings.push("Selected context exceeds the 100000-character input limit");
  return { prompt, context: { version: 1, revision: semanticHash, sources }, hash: semanticHash, estimatedTokens: Math.ceil(inputSize / 3), warnings };
}

export const activeRun = (document: CanvasDocument) => document.runs.find(run => run.state === "starting" || run.state === "running");
export function staleNodes(document: CanvasDocument): string[] {
  return document.nodes.filter(node => node.kind === "question" && node.generatedHash && node.generatedHash !== compileGraph(document, node.id).hash).map(node => node.id);
}
export const graphSnapshot = (document: CanvasGraph): CanvasGraph => structuredClone({ nodes: document.nodes, edges: document.edges });
