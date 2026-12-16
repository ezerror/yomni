import assert from "node:assert/strict";
import test from "node:test";
import { deliveryCases, deliveryEvidence, verifyDelivery } from "./delivery.mjs";

function sample(test) {
  return {
    phase: "passed", delivery: test.id.split("-")[0], newChat: !!test.newChat,
    receiptOperation: test.operation, terminalReadyMs: 500, interrupted: true, notes: [], refused: [],
    terminalStages: [
      "terminal.pty.started", "terminal.pty.output", "terminal.panel.attached",
      "terminal.panel.output", "terminal.panel.parsed",
      ...(test.holdTerminal ? ["terminal.view.wait.attach", "terminal.view.recovered"] : ["terminal.view.visible"]),
    ],
    deliveries: [
      { stage: "anchor", history: ["anchor"] },
      { stage: "interrupt", history: ["anchor", "interrupt"] },
      { stage: "edited", history: ["anchor", "edited"] },
      { stage: "terminal", history: ["anchor", "edited", "terminal"] },
      { stage: "reopened", history: ["anchor", "edited", "terminal", "reopened"] },
    ].map((entry, index) => test.id === "deadline"
      ? { ...entry, images: Number(index === 0), skills: Number(index === 0) }
      : entry),
  };
}

test("rejects losing an attachment or skill and leaking them into later turns", () => {
  const scenario = deliveryCases.find(c => c.id === "deadline");
  verifyDelivery(scenario, sample(scenario));
  for (const key of ["images", "skills"]) {
    for (const [index, count] of [[0, 0], [0, 2], [1, 1], [4, 1]]) {
      const report = sample(scenario);
      report.deliveries[index][key] = count;
      assert.throws(() => verifyDelivery(scenario, report));
    }
  }
});

test("delivery evidence requires the matching fault, a real terminal and exact histories", () => {
  const fresh = deliveryCases.find(c => c.id === "late-new");
  const report = sample(fresh);
  verifyDelivery(fresh, report);
  for (const changes of [
    { phase: "stopped" }, { newChat: false }, { delivery: "early" }, { receiptOperation: undefined },
    { receiptOperation: "conversation.start.unconfirmed" }, { interrupted: false },
    { terminalStages: undefined }, { terminalStages: [...report.terminalStages, "terminal.panel.attached"] },
    { terminalStages: report.terminalStages.slice(0, -1) },
    { terminalReadyMs: undefined }, { refused: ["unexpected provider"] },
    { deliveries: [report.deliveries[0], ...report.deliveries] },
  ]) assert.throws(() => verifyDelivery(fresh, { ...report, ...changes }));
  report.deliveries.at(-1).history.splice(1, 0, "interrupt");
  assert.throws(() => verifyDelivery(fresh, report));
});

test("a missing or failed delivery variant never produces a promotion", async () => {
  const runs = [];
  const runner = async (name, args) => {
    const test = deliveryCases.find(c => name === "delivery-" + c.id);
    runs.push(test.id);
    assert.equal(args.includes("--new-chat"), !!test.newChat);
    assert(args.includes(test.holdTerminal ? "--hold-terminal" : "--check-terminal-startup"));
    const data = sample(test);
    if (test.id === "repeat") data.receiptOperation = "conversation.start.receipt.recovered";
    return data;
  };
  await assert.rejects(deliveryEvidence({ rows: [] }, runner), /ZIP evidence/);
  assert(runs.includes("late-new") && runs.includes("repeat"));
  await assert.rejects(deliveryEvidence({ rows: [] },
    async name => sample(deliveryCases.find(c => name === "delivery-" + c.id))), /Unexpected sender/);
});

test("executes two isolated profiles at a time and drains the other profile on failure", async () => {
  const finished = [];
  let active = 0;
  let peak = 0;
  await assert.rejects(deliveryEvidence({ rows: [] }, async (name, args) => {
    const scenario = deliveryCases.find(c => name === "delivery-" + c.id);
    active++;
    peak = Math.max(peak, active);
    try {
      await Promise.resolve();
      if (scenario.id === "delay") throw new Error("isolated failure");
      await new Promise(resolve => setImmediate(resolve));
      return sample(scenario);
    } finally {
      finished.push(scenario.id);
      active--;
    }
  }), /isolated failure/);
  assert.equal(peak, 2);
  assert.equal(active, 0);
  assert.deepEqual(finished, ["delay", "late"]);
});
