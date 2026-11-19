import { expect, it } from "vitest";
import { codexQuota } from "../src/adapters/codex-quota";
const window = (usedPercent: number) => ({
  windowDurationMins: 10080,
  usedPercent,
  resetsAt: 2000000000,
});
it("keeps separate model buckets out of the account quota", () => {
  const quota = codexQuota(
    {
      rateLimits: { limitId: "spark", primary: window(100) },
      rateLimitsByLimitId: {
        codex: { primary: window(20) },
        spark: { limitName: "Spark", primary: window(100) },
      },
    },
    1000,
  );
  expect(quota?.windows).toEqual([
    { minutes: 10080, remainingPercent: 80, resetsAt: 2000000000000 },
  ]);
  expect(quota?.buckets).toContainEqual({
    id: "spark",
    label: "Spark",
    windows: [{ minutes: 10080, remainingPercent: 0, resetsAt: 2000000000000 }],
  });
  expect(
    codexQuota({ rateLimits: { limitId: "spark", primary: window(40) } })
      ?.windows,
  ).toEqual([]);
});
it("supports legacy replies and map-only account quota without inventing unknown numbers", () => {
  expect(
    codexQuota({ rateLimitsByLimitId: { codex: { primary: window(30) } } })
      ?.windows[0]?.remainingPercent,
  ).toBe(70);
  expect(
    codexQuota(
      {
        rateLimits: {
          primary: null,
          secondary: window(50),
          credits: { balance: "7.25" },
        },
        rateLimitResetCredits: { availableCount: 2 },
      },
      123,
    ),
  ).toMatchObject({
    observedAt: 123,
    balance: "7.25",
    resetCredits: 2,
    windows: [{ remainingPercent: 50 }],
  });
  expect(
    codexQuota({ rateLimits: { primary: { usedPercent: -1 } } }),
  ).toBeUndefined();
});
