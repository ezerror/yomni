import { expect, it } from "vitest";
import { messageContentParts } from "../src/shared/message-content";

it("routes visible plugin directives while leaving examples and incomplete output as text", () => {
  const directive = ':::yomni:example {"id":"player"}';
  expect(messageContentParts(`Before\n${directive}\r\nAfter`)).toEqual([
    { text: "Before\n" },
    { tag: "example", resource: '{"id":"player"}' },
    { text: "After" },
  ]);
  for (const content of [
    `\`\`\`text\n${directive}\n\`\`\``,
    `~~~\n${directive}\n~~~`,
    `    ${directive}`,
    `inline ${directive}`,
    ':::yomni:example {"id":',
    ":::yomni:example {invalid}",
    ':::yomni:example {"id":"player"} trailing',
    `:::yomni:example {"id":"${"a".repeat(4000)}"}`,
  ])
    expect(messageContentParts(content)).toEqual([{ text: content }]);
  const repeated = Array(13).fill(directive).join("\n");
  expect(
    messageContentParts(repeated).filter((part) => "tag" in part),
  ).toHaveLength(12);
});

it("routes bounded standalone extension data without treating examples or partial output as a surface", () => {
  const directive = 'example{"resource":"opaque"}';
  expect(messageContentParts(`Before\n${directive}\nAfter`)).toEqual([
    { text: "Before\n" },
    { tag: "example", resource: '{"resource":"opaque"}' },
    { text: "After" },
  ]);
  for (const content of [
    `\`\`\`\n${directive}\n\`\`\``,
    `    ${directive}`,
    `inline ${directive}`,
    'example{"resource":',
    `example{"text":"${"a".repeat(4000)}"}`,
  ])
    expect(messageContentParts(content)).toEqual([{ text: content }]);
});
