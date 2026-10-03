import { compileGraph } from "./graph";
import type { CanvasDocument, CanvasDocumentView, CanvasPreview } from "./types";

export function documentView(document: CanvasDocument, focusedId?: string): CanvasDocumentView {
  const { undo, redo, runs, nodes, ...metadata } = document;
  const latest = new Map(runs.map(run => [run.nodeId, run]));
  return { ...metadata, undoDepth: undo.length, redoDepth: redo.length,
    // Graph cards need excerpts, not every source body, answer and import identity.
    nodes: nodes.map(({ origin, selection, generatedHash, ...node }) => ({ ...node,
      body: node.body.slice(0, 1200), answer: node.answer.slice(0, 1200),
      ...(origin ? { origin: { sessionId: origin.sessionId, revision: origin.revision, messageIds: [] } } : {}),
    })),
    runs: [...latest.values()].map(({ input, prompt, context, ...run }) => ({ ...run,
      text: run.nodeId === focusedId ? run.text : run.text.slice(0, 1200),
      tools: run.nodeId === focusedId ? run.tools.slice(0, 100) : [],
      ...(run.nodeId === focusedId && context ? { context } : {}),
    })),
  };
}

export function previewView(document: CanvasDocument, focusedId: string): CanvasPreview {
  const preview = compileGraph(document, focusedId);
  let remaining = 100000;
  const sources = preview.context.sources.slice(0, 200).map(source => {
    const text = source.text.slice(0, Math.min(40000, remaining)); remaining -= text.length;
    return { ...source, text };
  });
  const omitted = sources.length !== preview.context.sources.length || sources.some((source, index) => source.text !== preview.context.sources[index]!.text);
  return { ...preview, context: { ...preview.context, sources },
    warnings: [...preview.warnings.slice(0, 200), ...(omitted ? ["Preview excerpts are bounded; reduce the selected context before execution"] : [])],
  };
}
