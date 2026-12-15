import { expect, it } from "vitest";
import { CodexUsageLimits } from "../src/protocols/codex-usage-limits";

const now = new Date(2026, 9, 1, 9, 5).getTime();
const update = "notification:account/rateLimits/updated";
const error = { error: { codexErrorInfo: "usageLimitExceeded", message: "not for logs" } };
function window(usedPercent: number, minutes: number) {
  return { usedPercent, resetsAt: now / 1000 + minutes * 60 };
}

it.each([
  [{primary:window(99,30), secondary:window(92,300)}, "session", 30],
  [{primary:window(100,30), secondary:window(100,300)}, "", 300],
  [{primary:window(100,30), secondary:{usedPercent:100}}, "", 0],
  [{primary:window(100,-1), secondary:window(100,300)}, "weekly", 300],
  [{primary:window(87,30)}, "", 0],
  [{primary:window(100,90), planType:"free"}, "", 90],
  [{primary:window(100,90), rateLimitReachedType:"workspace_credits_depleted"}, "credits", 90],
  [{primary:window(100,60*24*40)}, "session", 0],
] as const)("uses only known reset times from active windows %j", (rateLimits,name,minutes)=>{
  const quota = new CodexUsageLimits(()=>now);
  quota.observe(update,{rateLimits});
  expect(quota.diagnostic(error)).toEqual({
    level:"error",operation:"cli.codex.quota"+(name?"."+name:""),code:"MODEL_CONNECTION_RATE_LIMIT",
    ...(minutes && {durationMs:minutes*60_000}),
  });
});

it("merges partial account reports and respects explicit window clears",()=>{
  const quota=new CodexUsageLimits(()=>now);
  quota.observe(update,{rateLimits:{primary:window(100,60)}});
  quota.observe(update,{rateLimits:{secondary:window(100,10)}});
  expect(quota.diagnostic(error)?.durationMs).toBe(60*60_000);
  quota.observe(update,{rateLimits:{primary:null}});
  expect(quota.diagnostic(error)?.durationMs).toBe(10*60_000);
});

it("requires the typed variant even with a full report and familiar text",()=>{
  const quota=new CodexUsageLimits(()=>now,true);
  quota.observe(update,{rateLimits:{primary:window(100,60)}});
  expect(quota.diagnostic({error:{message:"You've hit your usage limit. Try again at 3:05 PM."}})).toBeUndefined();
});

it("uses typed additional details only when the clock is local",()=>{
  const payload={error:{...error.error,additionalDetails:"Try again at 9:20 AM."}};
  expect(new CodexUsageLimits(()=>now,true).diagnostic(payload)?.durationMs).toBe(16*60_000);
  expect(new CodexUsageLimits(()=>now,false).diagnostic(payload)?.durationMs).toBeUndefined();
});
