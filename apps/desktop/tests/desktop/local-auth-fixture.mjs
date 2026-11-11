import { createServer } from "node:http";

/** Isolated Auth fixture. Never contacts a hosted project or creates a real account. */
export async function localAuthFixture() {
  const credentials = {
    email: "personal@example.com",
    password: "preview-password-123",
  };
  const user = {
    id: "c711ae1f-95c9-4d70-9f83-0ec81f755927",
    aud: "authenticated",
    role: "authenticated",
    email: credentials.email,
    email_confirmed_at: "2026-11-10T00:00:00Z",
    created_at: "2026-11-10T00:00:00Z",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { display_name: "Yomni preview" },
    identities: [],
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    let body = "";
    for await (const part of request) body += part;
    const input = body ? JSON.parse(body) : {};
    let result = {},
      status = 200;
    if (url.pathname.endsWith("/settings"))
      result = { external: { email: true } };
    else if (
      url.pathname.endsWith("/token") &&
      (url.searchParams.get("grant_type") !== "password" ||
        (input.email === credentials.email &&
          input.password === credentials.password))
    ) {
      const payload = Buffer.from(
        JSON.stringify({
          sub: user.id,
          exp: Math.floor(Date.now() / 1000) + 3600,
          role: "authenticated",
        }),
      ).toString("base64url");
      result = {
        access_token:
          "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9." + payload + ".signature",
        refresh_token: "isolated-refresh",
        expires_in: 3600,
        token_type: "bearer",
        user,
      };
    } else if (url.pathname.endsWith("/user")) result = user;
    else if (!url.pathname.endsWith("/logout")) {
      status = 400;
      result = {
        code: "invalid_credentials",
        msg: "Invalid fixture credentials",
      };
    }
    response
      .writeHead(status, {
        "Content-Type": "application/json",
        "X-Supabase-Api-Version": "2024-01-01",
      })
      .end(JSON.stringify(result));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    credentials,
    config: {
      supabaseUrl: "http://127.0.0.1:" + server.address().port,
      supabasePublishableKey: "sb_publishable_fixture",
      callbackPort: 43183,
    },
    close: () => new Promise((done) => server.close(done)),
  };
}
