import { describe, expect, it } from "vitest";
import {
  groupMentionRecipients,
  type PickedGroupMention,
} from "../shared/group-mentions";

const members = [
  { id: "builder", name: "Builder" },
  { id: "checker", name: "Checker" },
  { id: "second-checker", name: "Checker" },
];

function picked(input: string, token: string, id?: string): PickedGroupMention {
  const start = input.indexOf(token);
  return { start, end: start + token.length, ...(id ? { id } : {}) };
}

describe("group message mentions", () => {
  it("keeps a selected member's identity alongside a typed name in transcript order", () => {
    const input = "@Builder then @Checker and @Builder";
    expect(
      groupMentionRecipients(input, members, [
        picked(input, "@Checker", "second-checker"),
      ]),
    ).toEqual(["builder", "second-checker"]);
    const reversed = "@Checker then @Builder";
    expect(
      groupMentionRecipients(reversed, members, [
        picked(reversed, "@Checker", "second-checker"),
      ]),
    ).toEqual(["second-checker", "builder"]);
  });

  it("includes typed and selected broadcasts alongside selected recipients", () => {
    const input = "@Checker before @everyone";
    const explicit = picked(input, "@Checker", "second-checker");
    const expected = ["second-checker", "builder", "checker"];
    expect(groupMentionRecipients(input, members, [explicit])).toEqual(
      expected,
    );
    expect(
      groupMentionRecipients(input, members, [
        explicit,
        picked(input, "@everyone"),
      ]),
    ).toEqual(expected);
  });

  it("requires choice for ambiguous or unknown raw names even when another recipient is selected", () => {
    const ambiguous = "@Builder @Checker";
    expect(() =>
      groupMentionRecipients(ambiguous, members, [
        picked(ambiguous, "@Builder", "builder"),
      ]),
    ).toThrow("Choose the recipient in the member selector");
    const unknown = "mail alice@example.com after @Builder and @Removed";
    expect(() =>
      groupMentionRecipients(unknown, members, [
        picked(unknown, "@Builder", "builder"),
      ]),
    ).toThrow("Choose a recipient who belongs to this group");
  });
});
