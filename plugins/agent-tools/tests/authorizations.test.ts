import { describe, expect, it } from "vitest";
import type { PluginContext, ServiceCallContext } from "@anypal/contracts";
import {
  TOOL_AUTHORIZATION_PERMISSION,
  type ToolAuthorizationClaim,
} from "@anypal/contracts/tool-provider";
import { ToolAuthorizations } from "../src/authorizations";

function fixture() {
  const owner = new AbortController(),
    caller = new AbortController(),
    grantEpoch = new AbortController(),
    run = new AbortController();
  let generation = 1,
    available = true;
  const manifest = {
    id: "example.provider",
    name: "Provider",
    version: "1",
    apiVersion: 1 as const,
    main: "test",
    permissions: ["example.permission.use"],
    declarations: {},
  };
  const host = {
    signal: owner.signal,
    grantedPermissions: new Set([TOOL_AUTHORIZATION_PERMISSION]),
    catalog: { list: () => [{ manifest, generation, available }] },
  } as unknown as PluginContext;
  const authorizations = new ToolAuthorizations(host, () => ({
    signal: run.signal,
    readOnly: false,
  }));
  const request: Omit<ToolAuthorizationClaim, "authorization"> = {
    phase: "execute",
    tool: "tool",
    revision: "revision-a",
    context: {
      projectId: "p",
      sessionId: "s",
      runId: "run",
      toolCallId: "call",
    },
    input: { value: 1 },
    preparedId: "prepared",
  };
  const options = {
    owner: manifest.id,
    generation: 1,
    definition: {
      id: "tool",
      title: "Tool",
      description: "Tool",
      inputSchema: {},
      requiredPermissions: manifest.permissions,
    },
    signal: run.signal,
    available: () => available,
  };
  const issue = () => ({
    ...request,
    authorization: authorizations.issue(request, options),
  });
  const context: ServiceCallContext = {
    caller: manifest.id,
    callerAuthority: {
      pluginId: manifest.id,
      manifest,
      grantedPermissions: manifest.permissions,
      signal: caller.signal,
      available: () => !caller.signal.aborted,
    },
    authorizationSignal: grantEpoch.signal,
    signal: new AbortController().signal,
    depth: 1,
    projectId: "p",
    sessionId: "s",
  };
  return {
    authorizations,
    issue,
    request,
    options,
    context,
    owner,
    caller,
    grantEpoch,
    run,
    replace: () => {
      generation++;
    },
    withdraw: () => {
      available = false;
    },
  };
}

describe("point tool authorizations", () => {
  it("pins phase, scope, revision, input, preparation and real target before consuming a token exactly once", () => {
    const f = fixture(),
      claim = f.issue();
    for (const changed of [
      { phase: "prepare" },
      { revision: "revision-b" },
      { input: { value: 2 } },
      { preparedId: "other" },
      { context: { ...claim.context, runId: "other" } },
    ])
      expect(() =>
        f.authorizations.claim({ ...claim, ...changed }, f.context),
      ).toThrow(/authorization/);
    expect(() =>
      f.authorizations.claim(claim, { ...f.context, caller: "example.other" }),
    ).toThrow(/authorization/);
    expect(f.authorizations.claim(claim, f.context).permissionBudget).toEqual([
      "example.permission.use",
    ]);
    expect(() => f.authorizations.claim(claim, f.context)).toThrow(
      /already used/,
    );
  });
  it("revokes a returned reference grant with the target's captured permission epoch after the claim RPC ends", () => {
    const f = fixture();
    const grant = f.authorizations.claim(f.issue(), f.context);
    expect(grant.signal.aborted).toBe(false);
    f.grantEpoch.abort(new Error("permission withdrawn"));
    expect(grant.signal.aborted).toBe(true);
    const nextEpoch = new AbortController();
    const fresh = f.authorizations.claim(f.issue(), {
      ...f.context,
      authorizationSignal: nextEpoch.signal,
    });
    expect(fresh.signal.aborted).toBe(false);
    expect(grant.signal.aborted).toBe(true);
    f.owner.abort();
    expect(fresh.signal.aborted).toBe(true);
  });
  it("refuses old target generations and cancelled or withdrawn operations", () => {
    const f = fixture(),
      old = f.issue();
    f.replace();
    expect(() => f.authorizations.claim(old, f.context)).toThrow(
      /authorization/,
    );
    const cancelled = fixture(),
      claim = cancelled.issue();
    cancelled.run.abort();
    expect(() =>
      cancelled.authorizations.claim(claim, cancelled.context),
    ).toThrow(/authorization/);
    const withdrawn = fixture(),
      pending = withdrawn.issue();
    withdrawn.withdraw();
    expect(() =>
      withdrawn.authorizations.claim(pending, withdrawn.context),
    ).toThrow(/authorization/);
  });
});
