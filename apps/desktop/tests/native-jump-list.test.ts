import { beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: { setJumpList: vi.fn(() => "ok") } }));
import { app } from "electron";
import { NativeJumpList } from "../src/main/platform/native-jump-list";

beforeEach(() => vi.mocked(app.setJumpList).mockReset().mockReturnValue("ok"));

const tasks = {
  type: "tasks" as const,
  title: "Actions",
  items: [{ title: "New", args: "--new" }],
};
const recent = {
  title: "Recent",
  items: [{ title: "Example", args: "--open=example" }],
};

it("uses the standard Tasks category for declared actions", () => {
  expect(new NativeJumpList().set([tasks])).toBe(true);
  expect(app.setJumpList).toHaveBeenCalledExactlyOnceWith([
    {
      type: "tasks",
      items: [
        expect.objectContaining({ type: "task", title: "New", args: "--new" }),
      ],
    },
  ]);
});

it("preserves named custom groups and combines declared task groups", () => {
  expect(
    new NativeJumpList().set([
      recent,
      tasks,
      { ...tasks, items: [{ title: "Other", args: "--other" }] },
    ]),
  ).toBe(true);
  expect(app.setJumpList).toHaveBeenCalledExactlyOnceWith([
    {
      type: "custom",
      name: "Recent",
      items: [expect.objectContaining({ args: "--open=example" })],
    },
    {
      type: "tasks",
      items: [
        expect.objectContaining({ args: "--new" }),
        expect.objectContaining({ args: "--other" }),
      ],
    },
  ]);
});

it("keeps only declared tasks after privacy denial and does not retry custom groups during this lifetime", () => {
  const list = new NativeJumpList();
  vi.mocked(app.setJumpList).mockReturnValueOnce(
    "customCategoryAccessDeniedError",
  );
  expect(list.set([recent, tasks])).toBe(false);
  expect(app.setJumpList).toHaveBeenNthCalledWith(2, [
    { type: "tasks", items: [expect.objectContaining({ args: "--new" })] },
  ]);
  list.clear();
  expect(app.setJumpList).toHaveBeenNthCalledWith(3, null);
  expect(list.set([{ ...recent, title: "Changed" }, tasks])).toBe(false);
  expect(app.setJumpList).toHaveBeenNthCalledWith(4, [
    { type: "tasks", items: [expect.objectContaining({ args: "--new" })] },
  ]);
  expect(list.set([tasks])).toBe(true);
  expect(app.setJumpList).toHaveBeenCalledTimes(5);
});

it("does not treat unrelated failures as a privacy denial", () => {
  const list = new NativeJumpList();
  vi.mocked(app.setJumpList).mockReturnValueOnce("error");
  expect(list.set([recent])).toBe(false);
  expect(app.setJumpList).toHaveBeenCalledTimes(1);
  expect(list.set([recent])).toBe(true);
  expect(app.setJumpList).toHaveBeenLastCalledWith([
    {
      type: "custom",
      name: "Recent",
      items: [expect.objectContaining({ args: "--open=example" })],
    },
  ]);
});
