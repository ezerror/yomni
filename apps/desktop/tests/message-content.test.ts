import { expect, it } from "vitest";
import { messageContentParts } from "../src/shared/message-content";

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
