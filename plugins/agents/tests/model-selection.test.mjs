import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv from "ajv";
import { AgentStore } from "../src/store.ts";
import { settingsCommands } from "../src/ui.ts";
import {
  availableReasoningEfforts,
  isSelectionAvailable,
  reasoningEfforts,
  selectAgentModel,
} from "../src/model-selection.ts";

const options = {
  tools: [],
  models: [
    {
      profileId: "fixture",
      name: "Fixture",
      models: ["Default only", "Deep", "Quick", "No options"],
      efforts: {
        "Default only": ["default"],
        Deep: ["high", "max"],
        Quick: ["low", "high"],
        "No options": [],
      },
      defaultEfforts: { "Default only": "default", Deep: "high", Quick: "low" },
    },
  ],
};

test("agent model changes preserve supported efforts and use the model's actual default otherwise", () => {
  const maximum = {
    profileId: "fixture",
    model: "Deep",
    reasoningEffort: "max",
  };
  assert.deepEqual(
    selectAgentModel(options, "fixture", "Deep", maximum),
    maximum,
  );
  assert.equal(
    selectAgentModel(options, "fixture", "Default only", maximum)
      .reasoningEffort,
    "default",
  );
  assert.equal(
    selectAgentModel(options, "fixture", "Deep", {
      ...maximum,
      reasoningEffort: "default",
    }).reasoningEffort,
    "high",
  );
  assert.equal(
    selectAgentModel(options, "fixture", "Quick", {
      ...maximum,
      reasoningEffort: "high",
    }).reasoningEffort,
    "high",
  );
  const withoutDefaults = {
    ...options,
    models: [{ ...options.models[0], defaultEfforts: undefined }],
  };
  assert.equal(
    selectAgentModel(withoutDefaults, "fixture", "Quick", maximum)
      .reasoningEffort,
    "low",
  );
  assert.deepEqual(
    availableReasoningEfforts(options, {
      profileId: "fixture",
      model: "Default only",
    }),
    ["default"],
  );
  assert.deepEqual(
    availableReasoningEfforts(options, {
      profileId: "fixture",
      model: "No options",
    }),
    [],
  );
  assert.throws(
    () => selectAgentModel(options, "fixture", "No options"),
    /Choose an available model/,
  );
  assert.equal(
    isSelectionAvailable(options, { ...maximum, model: "Default only" }),
    false,
  );
  assert.equal(isSelectionAvailable(options, undefined), true);
});

test("default and max survive public settings save, restart and resolved agent/team execution definitions", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-agent-efforts-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const context = {
    projectId: "project",
    sessionId: "",
    runId: "settings",
    signal: new AbortController().signal,
  };
  for (const [model, reasoningEffort] of [
    ["Default only", "default"],
    ["Deep", "max"],
  ]) {
    const store = new AgentStore(directory);
    await store.load();
    const commands = settingsCommands(
      {
        services: {
          delegation: {
            call: async (method) => {
              assert.equal(method, "options");
              return options;
            },
          },
        },
      },
      store,
      ["read", "save"].map((action) => ({
        id: `yomni.agents.settings.${action}`,
        title: action,
      })),
    );
    const current = await commands[0].run({}, { context });
    const { scope, ...profile } = current.rows.find(
      (item) => item.id === "reviewer",
    );
    const selection = { profileId: "fixture", model, reasoningEffort };
    await commands[1].run(
      { revision: current.revision, scope, profile: { ...profile, selection } },
      { context },
    );
    const restarted = new AgentStore(directory);
    await restarted.load();
    assert.deepEqual(
      restarted.snapshot("project").rows.find((item) => item.id === profile.id)
        .selection,
      selection,
    );
    assert.deepEqual(
      restarted.resolve("project", profile.id).role.selection,
      selection,
    );
    assert.deepEqual(
      restarted
        .resolve("project", "engineering")
        .members.find((item) => item.id === profile.id).selection,
      selection,
    );
    const frozen = restarted.resolve("project", profile.id);
    await restarted.save(
      "project",
      scope,
      restarted.snapshot("project").revision,
      { ...profile, selection: undefined },
    );
    assert.deepEqual(
      frozen.role.selection,
      selection,
      "A resolved execution retains its committed model settings",
    );
  }
});

test("settings reject unsupported model efforts before committing any profile change", async (t) => {
  t.mock.method(console, "warn", () => {});
  const directory = await mkdtemp(join(tmpdir(), "yomni-agent-efforts-invalid-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new AgentStore(directory);
  await store.load();
  const commands = settingsCommands(
    {
      services: {
        delegation: {
          call: async (method) => {
            assert.equal(method, "options");
            return options;
          },
        },
      },
    },
    store,
    [{ id: "yomni.agents.settings.save", title: "Save" }],
  );
  const { scope, ...profile } = store.snapshot(null).rows[0];
  const context = {
    sessionId: "",
    runId: "settings",
    signal: new AbortController().signal,
  };
  for (const [model, reasoningEffort] of [
    ["Default only", "medium"],
    ["Deep", "default"],
    ["No options", "default"],
  ]) {
    await assert.rejects(
      commands[0].run(
        {
          revision: 0,
          scope,
          profile: {
            ...profile,
            selection: { profileId: "fixture", model, reasoningEffort },
          },
        },
        { context },
      ),
      /Choose an available model/,
    );
    assert.equal(store.snapshot(null).revision, 0);
  }
});

test("agent command schema admits the complete public reasoning set and requires model effort metadata", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("../yomni-manifest.json", import.meta.url), "utf8"),
  );
  const schema = manifest.declarations.provides.commands.find(
    (command) => command.id === "yomni.agents.settings.save",
  ).inputSchema;
  assert.deepEqual(
    schema.properties.profile.properties.selection.properties.reasoningEffort
      .enum,
    [...reasoningEfforts],
  );
  assert.equal(manifest.consumes.delegation.contract, "yomni.runs.delegation");
  const validate = new Ajv({ allErrors: true }).compile(schema);
  const input = {
    revision: 0,
    scope: "personal",
    profile: {
      id: "reviewer",
      name: "Reviewer",
      description: "",
      kind: "agent",
      prompt: "Review the code",
      members: [],
      archived: false,
      selection: {
        profileId: "fixture",
        model: "Deep",
        reasoningEffort: "default",
      },
    },
  };
  for (const reasoningEffort of reasoningEfforts) {
    input.profile.selection.reasoningEffort = reasoningEffort;
    assert.equal(validate(input), true, JSON.stringify(validate.errors));
  }
  input.profile.selection.reasoningEffort = "unsupported";
  assert.equal(validate(input), false);
  assert(validate.errors.some((error) => error.keyword === "enum"));
});
