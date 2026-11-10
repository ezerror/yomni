import { expect, it } from "vitest";
import { oauthCallback } from "../src/oauth-callback";
it("requires the per-attempt path, accepts one code, and rejects repeated callbacks", async () => {
  const receiver = await oauthCallback(0, new AbortController().signal);
  try {
    const url = new URL(receiver.redirectTo);
    const wrong = await fetch(url.origin + "/auth/callback/wrong?code=stolen");
    expect(wrong.status).toBe(404);
    const duplicate = await fetch(receiver.redirectTo + "?code=one&code=two");
    expect(duplicate.status).toBe(400);
    const accepted = await fetch(receiver.redirectTo + "?code=valid-code");
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get("cache-control")).toBe("no-store");
    expect(await receiver.code).toBe("valid-code");
    expect((await fetch(receiver.redirectTo + "?code=replayed")).status).toBe(
      404,
    );
  } finally {
    await receiver.close();
  }
});
it("handles provider refusal without reflecting provider-controlled text", async () => {
  const receiver = await oauthCallback(0, new AbortController().signal);
  const result = expect(receiver.code).rejects.toThrow("account.oauthFailed");
  try {
    const response = await fetch(
      receiver.redirectTo + "?error=denied&error_description=private-details",
    );
    expect(await response.text()).not.toContain("private-details");
    await result;
  } finally {
    await receiver.close();
  }
});
