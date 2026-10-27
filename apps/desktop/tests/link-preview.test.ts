import { describe, expect, it, vi } from "vitest";
import {
  LinkPreviewService,
  parseLinkPreview,
} from "../src/main/services/link-preview-service";

describe("web link preview", () => {
  it("reads OG metadata independently of attribute order and resolves relative covers", () => {
    const preview = parseLinkPreview(
      `<head>
      <title>Fallback title</title>
      <meta content="An &quot;article&quot; &amp; 中文" property="og:title">
      <meta name='description' content='Summary &gt; details'>
      <meta property=og:image content="/cover.png">
      <meta property="og:site_name" content="Example">
      </head><body><meta property="og:title" content="Wrong"></body>`,
      "https://example.com/article#section",
    );
    expect(preview).toEqual({
      url: "https://example.com/article",
      site: "Example",
      title: 'An "article" & 中文',
      description: "Summary > details",
      image: "https://example.com/cover.png",
    });
  });
  it("ignores comments/scripts and rejects unsafe image protocols or private hosts", () => {
    const html = `<!-- <meta property="og:title" content="Wrong"> --><script>const html='<meta property="og:title" content="Wrong">'</script><title>Actual &#x4e2d;&#25991;</title>`;
    expect(parseLinkPreview(html, "https://example.com").title).toBe(
      "Actual 中文",
    );
    for (const image of [
      "javascript:alert(1)",
      "file:///secret",
      "http://127.0.0.1/x",
      "http://[::1]/x",
      "http://localhost/x",
    ])
      expect(
        parseLinkPreview(
          `<meta property="og:image" content="${image}">`,
          "https://example.com",
        ).image,
      ).toBeUndefined();
  });
  it("deduplicates concurrent hovers, caches results and sends no credentials", async () => {
    const request = vi.fn(
      async () =>
        new Response("<title>Page title</title>", {
          headers: { "content-type": "text/html" },
        }),
    );
    const validate = vi.fn(async () => {});
    const service = new LinkPreviewService(request, validate);
    const [a, b] = await Promise.all([
      service.get("https://example.com/a"),
      service.get("https://example.com/a#section"),
    ]);
    expect(a.title).toBe("Page title");
    expect(b).toEqual(a);
    await service.get("https://example.com/a");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]).toEqual([
      "https://example.com/a",
      expect.objectContaining({ credentials: "omit", redirect: "manual" }),
    ]);
  });
  it("validates every redirect and never fetches a private redirect target", async () => {
    const request = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/admin" },
        }),
    );
    const service = new LinkPreviewService(request, async () => {});
    expect((await service.get("https://example.com")).title).toBe(
      "example.com",
    );
    expect(request).toHaveBeenCalledTimes(1);
    expect(() => service.get("file:///etc/passwd")).toThrow();
    expect(() => service.get("http://localhost")).toThrow();
  });
  it("cancels a large body at the preview limit and falls back for non-HTML or failed requests", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            "<title>Bounded</title>" + "x".repeat(300_000),
          ),
        );
      },
      cancel,
    });
    const service = new LinkPreviewService(
      vi.fn(
        async () =>
          new Response(stream, { headers: { "content-type": "text/html" } }),
      ),
      async () => {},
    );
    expect((await service.get("https://example.com")).title).toBe("Bounded");
    expect(cancel).toHaveBeenCalled();
    for (const response of [
      async () =>
        new Response("pdf", { headers: { "content-type": "application/pdf" } }),
      async () => {
        throw Error("Offline");
      },
    ]) {
      const fallback = await new LinkPreviewService(
        response,
        async () => {},
      ).get("https://example.com");
      expect(fallback).toMatchObject({ title: "example.com", description: "" });
    }
  });
});
