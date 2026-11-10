import { vi } from "vitest";
export const person = {
  id: "10acbde9-5112-4c9b-b2df-512c66e2ca82",
  aud: "authenticated",
  role: "authenticated",
  email: "person@example.com",
  email_confirmed_at: "2026-11-10T00:00:00Z",
  created_at: "2026-11-10T00:00:00Z",
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { display_name: "Personal user" },
  identities: [],
};
export function authBackend() {
  let user = structuredClone(person);
  let revoked = false;
  let failure: string | undefined;
  const requests: { url: URL; body: Record<string, unknown> }[] = [];
  const session = () => ({
    access_token: [
      btoa('{"alg":"HS256","typ":"JWT"}'),
      Buffer.from(
        JSON.stringify({
          sub: user.id,
          exp: Math.floor(Date.now() / 1000) + 3600,
          role: "authenticated",
        }),
      ).toString("base64url"),
      "signature",
    ].join("."),
    refresh_token: "private-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    user,
    provider_token: "private-provider-token",
  });
  const fetcher = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(
        typeof input === "string" || input instanceof URL
          ? String(input)
          : input.url,
      );
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : {};
      requests.push({ url, body });
      let status = 200,
        result: unknown = {};
      const path = url.pathname;
      if (failure) {
        status = 400;
        result = { code: failure, msg: "SECRET provider stack trace" };
      } else if (path.endsWith("/settings"))
        result = { external: { google: true, github: true, email: true } };
      else if (path.endsWith("/signup")) result = { user, session: null };
      else if (path.endsWith("/token")) {
        if (
          url.searchParams.get("grant_type") === "password" &&
          body.password !== "correct-password"
        ) {
          status = 400;
          result = {
            code: "invalid_credentials",
            msg: "Invalid login credentials",
          };
        } else {
          revoked = false;
          result = session();
        }
      } else if (path.endsWith("/verify")) {
        if (body.token !== "123456") {
          status = 403;
          result = { code: "otp_expired", msg: "Code invalid" };
        } else {
          revoked = false;
          result = session();
        }
      } else if (path.endsWith("/user")) {
        if (revoked) {
          status = 401;
          result = { code: "session_not_found", msg: "Revoked" };
        } else {
          if (body.data)
            user = {
              ...user,
              user_metadata: {
                ...user.user_metadata,
                ...(body.data as object),
              },
            };
          result = user;
        }
      } else if (path.endsWith("/logout")) {
        revoked = true;
      } else if (!path.endsWith("/recover") && !path.endsWith("/resend"))
        throw new Error("Unexpected auth request: " + url);
      return new Response(JSON.stringify(result), {
        status,
        headers: {
          "Content-Type": "application/json",
          "X-Supabase-Api-Version": "2024-01-01",
        },
      });
    },
  ) as unknown as typeof globalThis.fetch;
  return {
    fetch: fetcher,
    requests,
    revoke: () => {
      revoked = true;
    },
    fail: (code?: string) => {
      failure = code;
    },
  };
}
