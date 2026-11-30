import { describe, expect, it } from "vitest";
import {
  groupHandoffDirectives,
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

it("only routes explicit completed-reply handoffs outside quotes and code", () => {
  const reviewer = { id: "qa", name: "Quality Review" };
  const valid = [
    "@Quality Review ordinarily mentioned",
    "Some prose: Handoff: @Quality Review should not wake",
    "> Handoff: @Quality Review quoted",
    "Handoff: @Quality Review is a continuation of the quote",
    "",
    "```text",
    "Handoff: @Quality Review fenced",
    "```",
    "    Handoff: @Quality Review indented code",
    "Handoff: @Checker ambiguous name",
    "Handoff: @Builder same sender",
    "Handoff: @everyone no broadcast",
    "Handoff: @Outsider missing member",
    "Handoff: @Quality Reviewer not the same name",
    "handoff: @Quality Review Run node verify.cjs and give its real exit code.",
    "Handoff: @Quality Review duplicate assignment",
  ].join("\n");
  expect(
    groupHandoffDirectives(valid, [...members, reviewer], "builder"),
  ).toEqual([
    {
      member: reviewer,
      task: "Run node verify.cjs and give its real exit code.",
    },
  ]);
});

it("does not dispatch directives hidden in raw HTML, including multiline attributes", () => {
  const reviewer = { id: "qa", name: "Quality Review" };
  const directives = [
    "<!--\nHandoff: @Quality Review hidden by comment\n-->",
    "<!-- closed --> <!--\nHandoff: @Quality Review hidden by second comment\n-->",
    "Before inline <!--\nHandoff: @Quality Review hidden by inline comment\n--> after",
    "<script>\n\nHandoff: @Quality Review hidden in script after blank\n</script>",
    "<div>\nHandoff: @Quality Review hidden in div\n</div>",
    'Before inline <a title="\nHandoff: @Quality Review hidden in title\n"> after',
    "<?\nHandoff: @Quality Review hidden by instruction\n?>",
    "<![CDATA[\nHandoff: @Quality Review hidden in CDATA\n]]>",
    "<script>closed</script>\nHandoff: @Quality Review Visible task after script closes.",
  ].join("\n\n");
  expect(groupHandoffDirectives(directives, [reviewer], "lead")).toEqual([
    { member: reviewer, task: "Visible task after script closes." },
  ]);
});
