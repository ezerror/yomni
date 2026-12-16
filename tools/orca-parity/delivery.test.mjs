import assert from "node:assert/strict";
import test from "node:test";
import { deliveryArgs, deliveryCases, deliveryEvidence, verifyDelivery } from "./delivery.mjs";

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

test("a missing or failed delivery variant never produces a promotion", () => {
  const reports = deliveryCases.map(test => {
    const args = deliveryArgs(test);
    assert.equal(args.includes("--new-chat"), !!test.newChat);
    assert(args.includes(test.holdTerminal ? "--hold-terminal" : "--check-terminal-startup"));
    return { name: "delivery-" + test.id, report: sample(test) };
  });
  const publish = input => deliveryEvidence({ rows: [] }, input);
  assert.throws(() => publish(reports.slice(1)));
  assert.throws(() => publish([...reports.slice(1), reports[1]]), /Missing delivery check/);
  assert.throws(() => publish(reports), /Unexpected sender/);
  reports.find(row => row.name === "delivery-repeat").report.receiptOperation = "conversation.start.receipt.recovered";
  assert.throws(() => publish(reports), /ZIP evidence/);
});
