import { expect, it } from "vitest";
import { panelFileKey, panelFileTarget } from "../src/features/panels/panel-file-target";

it("keeps different locations in the same file eligible for tab reuse", () => {
  expect(panelFileTarget(JSON.stringify({
    path: "D:\\Repo\\todo\\index.html",
    line: 12,
    navigationId: "navigation",
  }))).toEqual({ path: "D:\\Repo\\todo\\index.html", located: true, navigationId: "navigation" });
  expect(panelFileTarget('{"path":"todo/index.html","mode":"special"}')).toBeUndefined();
  expect(panelFileKey("todo/index.html", "D:/Repo")).toBe(
    panelFileKey("/D:/repo/todo/index.html"),
  );
  expect(panelFileKey("/repo/Index.html")).not.toBe(panelFileKey("/repo/index.html"));
  expect(panelFileKey("reports/a#b.md", "ssh://host/repo")).toBe(
    "ssh://host/repo/reports/a%23b.md",
  );
});

it("recognizes a repeat reveal without a line number", () => {
  expect(panelFileTarget('{"path":"alpha/index.txt","navigationId":"reveal"}')).toEqual({
    path: "alpha/index.txt",
    located: false,
    navigationId: "reveal",
  });
});
