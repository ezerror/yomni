import { expect, it } from "vitest";
import {
  connectorReference,
  connectorTarget,
} from "../ui/features/chat/connector-actions";
import { resolveContextReferences } from "../ui/features/chat/resolve-context-references";
import { composerInlineToken } from "@yomni/plugin-sdk/composer-ui";

it("resolves two inline connectors in sentence order without appending context blocks", async () => {
  const notes = connectorReference("notes", "Notion");
  const repo = connectorReference("repo", "GitHub");
  const input =
    "从" + composerInlineToken(repo) + "同步到" + composerInlineToken(notes);
  const result = await resolveContextReferences(
    input,
    [notes, repo],
    async (ref) => ({
      inlineToken: composerInlineToken(ref),
      text: "@" + ref.title,
    }),
    { changed: () => "", limit: "", unavailable: "" },
  );
  expect(result).toBe("从@GitHub同步到@Notion");
  expect(connectorTarget(notes)).toEqual({ instance: "notes" });
});
it("uses only the connector when restoring an earlier action-specific draft", () => {
  const legacy = {
    ...connectorReference("a", "Wiki"),
    resourceId: JSON.stringify(["a", "wiki-search"]),
  };
  expect(connectorTarget(legacy)).toEqual({ instance: "a" });
});
