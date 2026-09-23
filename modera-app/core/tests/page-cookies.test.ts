import { expect, it, vi } from "vitest";
import { browserCookies } from "../apps/desktop/src/main/web-preview/page-cookies";
it("masks full values by default, pages results and reveals only on explicit request", async () => {
  const cookies = {
    get: vi.fn(async () => [
      {
        name: "auth",
        value: "secret-token",
        domain: "example.com",
        path: "/",
        httpOnly: true,
      },
      { name: "b", value: "b", domain: "example.com", path: "/" },
    ]),
  } as unknown as Electron.Cookies;
  const masked = await browserCookies(cookies, { type: "cookies", limit: 1 });
  expect(JSON.stringify(masked)).not.toContain("secret-token");
  expect(masked).toMatchObject({ masked: true, total: 2, nextOffset: 1 });
  expect(
    await browserCookies(cookies, { type: "cookies", showValues: true }),
  ).toMatchObject({
    masked: false,
    cookies: [{ value: "secret-token" }, { value: "b" }],
  });
});
it("deletes only exact domain matches and validates deletion input", async () => {
  const remove = vi.fn(async () => {});
  const cookies = {
    remove,
    get: vi.fn(async () => [
      {
        name: "auth",
        value: "x",
        domain: ".example.com",
        path: "/app",
        secure: true,
      },
      { name: "auth", domain: "sub.example.com", path: "/" },
    ]),
  } as unknown as Electron.Cookies;
  expect(
    await browserCookies(cookies, {
      type: "cookieDelete",
      domain: "example.com",
      name: "auth",
    }),
  ).toMatchObject({ deleted: 1 });
  expect(remove).toHaveBeenCalledExactlyOnceWith(
    "https://example.com/app",
    "auth",
  );
  await expect(
    browserCookies(cookies, {
      type: "cookieDelete",
      domain: "https://example.com",
      name: "auth",
    }),
  ).rejects.toThrow();
});
