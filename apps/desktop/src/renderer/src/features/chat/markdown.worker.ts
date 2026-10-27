import {
  parseMarkdown,
  type MarkdownRequest,
  type MarkdownResponse,
} from "./markdown-parse";

const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<MarkdownRequest>) => void;
  postMessage: (response: MarkdownResponse) => void;
};
scope.onmessage = ({ data }) => {
  try {
    scope.postMessage(parseMarkdown(data));
  } catch (error) {
    scope.postMessage({ id: data.id, error: String(error) });
  }
};
