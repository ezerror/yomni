import { describe, expect, it } from "vitest";
import { operationErrorDetail, operationErrorNotice } from "@yomni/contracts";

describe("operation failure presentation", () => {
  it("preserves an OS failure and removes nested Electron invoke wrappers", () => {
    expect(
      operationErrorDetail(
        new Error(
          "Error invoking remote method 'pty:create': Error: Cannot create process, error code: 267",
        ),
      ),
    ).toBe("Cannot create process, error code: 267");
    expect(
      operationErrorDetail(
        "Error: Error invoking remote method 'yomni.frontend.action': Error: ENOENT: no such file or directory, realpath 'D:\\moved'",
      ),
    ).toContain("ENOENT: no such file or directory");
    expect(operationErrorDetail("\x1b[2Jfailed\x00")).toBe("failed");
  });
  it("distinguishes missing paths from connections and authorization failures", () => {
    expect(
      operationErrorNotice(
        "Error invoking remote method 'plugins:ui-request': Error: connect ECONNREFUSED 127.0.0.1:1070",
      ).kind,
    ).toBe("connection");
    expect(
      operationErrorNotice(
        Object.assign(new Error("missing"), { code: "ENOENT" }),
      ).kind,
    ).toBe("missing");
    expect(operationErrorNotice("EPERM: operation not permitted").kind).toBe(
      "permission",
    );
    expect(operationErrorNotice("ETIMEDOUT").kind).toBe("timeout");
    expect(
      operationErrorNotice("private diagnostic").description,
    ).not.toContain("private diagnostic");
    expect(operationErrorNotice("ECONNREFUSED", "en").title).toBe(
      "Connection unavailable",
    );
  });
});
