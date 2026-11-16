import assert from "node:assert/strict";
import test from "node:test";
import { inferAgentSupportMetadata } from "../packages/plugin-build/src/agent-support-metadata.mjs";

const observer = (permissions = []) => ({
  permissions,
  provides: {
    "example.observer.observations": {
      contract: "yomni.agent-support.observation-provider",
      apiVersion: 1,
    },
  },
});

test("a completion observer does not consume model generation unless it requests generation permission", () => {
  const passive = inferAgentSupportMetadata("example.observer", observer());
  assert.equal(passive.consumes?.observationGeneration, undefined);
  assert.equal(passive.requiresHost["yomni.context.selectService"], undefined);
  assert.ok(!passive.permissions.includes("yomni.models.generate"));

  const generating = inferAgentSupportMetadata(
    "example.observer",
    observer(["yomni.models.generate"]),
  );
  assert.deepEqual(generating.consumes.observationGeneration, {
    contract: "yomni.runs.observation-generation",
    apiVersion: 1,
    optional: true,
    autoBind: true,
    bindingMode: "dynamic",
  });
  assert.equal(generating.requiresHost["yomni.context.selectService"], 1);
});
