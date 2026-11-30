import { expect, it } from "vitest";
import {
  conversationLink,
  parseConversationLink,
} from "@yomni/contracts/application-ui";
import { applicationLaunchInput } from "../src/main/platform/application-launch-input";

const sessionId = "c43933c1-0d3b-4a6d-b218-9d9a0f9c942e";
const url = `yomni://conversations/${sessionId}`;

it("formats local conversation and message targets without encoding an action", () => {
  expect(conversationLink({ sessionId })).toBe(url);
  const target = { sessionId, messageId: "harness:reply-2" };
  expect(conversationLink(target)).toBe(url + "?message=harness%3Areply-2");
  expect(parseConversationLink(conversationLink(target))).toEqual(target);
});

it.each([
  "yomni://send/" + sessionId,
  url + "?file=local.txt",
  url + "?message=id&message=other",
  url + "?message=%2e%2e%2fetc",
  url + "?message=%FF",
  url + "#fragment",
  url + "/",
  " " + url,
  url + "\n",
])("does not admit %s", (input) => {
  expect(parseConversationLink(input)).toBeUndefined();
});

it("forwards both cold and second-instance arguments with unique link sequences", () => {
  const cold = ["D:\\Yomni\\Yomni.exe", url, "D:\\other files\\example.md"];
  const hot = [cold[0]!, "--", url + "?message=message-1"];
  expect(applicationLaunchInput(cold, "D:\\root", 0)).toEqual({
    arguments: cold,
    cwd: "D:\\root",
    conversationLink: { url, sequence: 0 },
  });
  expect(applicationLaunchInput(hot, "D:\\other", 1)).toEqual({
    arguments: hot,
    cwd: "D:\\other",
    conversationLink: { url: hot[2], sequence: 1 },
  });
  expect(
    applicationLaunchInput([cold[0]!, cold[2]!], "D:\\root", 2),
  ).not.toHaveProperty("conversationLink");
});
