import { expect, it } from "vitest";
import {
  createWorkbenchArgumentRouter,
  parseWorkbenchArguments,
} from "../src/frontend/app/launch-arguments";

it("interprets the existing conversation shortcuts without treating native flags as business actions", () => {
  expect(
    parseWorkbenchArguments({ arguments: ["pal.exe", "--pal-task=session"] }),
  ).toEqual({ type: "conversation", sessionId: "session" });
  expect(
    parseWorkbenchArguments({ arguments: ["pal.exe", "--pal-new-chat"] }),
  ).toEqual({ type: "new-conversation" });
  expect(
    parseWorkbenchArguments({ arguments: ["pal.exe", "--user-dir=C:/data"] }),
  ).toBeUndefined();
});

it("keeps launch actions until the signed-in workbench mounts and delivers repeated second-instance actions", async () => {
  const router = createWorkbenchArgumentRouter();
  let receive!: (input: unknown) => void;
  const dispose = router.mount({
    input: async () => ({ arguments: ["--pal-task=first"] }),
    onInputChanged: (callback) => {
      receive = callback;
      return () => {};
    },
  });
  await Promise.resolve();
  const actions: unknown[] = [];
  const stop = router.listen((action) => actions.push(action));
  receive({ arguments: ["--pal-new-chat"] });
  receive({ arguments: ["--pal-new-chat"] });
  expect(actions).toEqual([
    { type: "conversation", sessionId: "first" },
    { type: "new-conversation" },
    { type: "new-conversation" },
  ]);
  stop();
  receive({ arguments: ["--pal-task=after-login"] });
  router.listen((action) => actions.push(action));
  expect(actions.at(-1)).toEqual({
    type: "conversation",
    sessionId: "after-login",
  });
  dispose();
});
