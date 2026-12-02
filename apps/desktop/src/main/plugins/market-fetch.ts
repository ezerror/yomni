import { fetchManualRedirect } from "../platform/native-manual-fetch";

/** Marketplace downloads inspect each Chromium redirect without session cookies. */
export const marketFetch: typeof fetch = async (input, init) =>
  fetchManualRedirect(new Request(input, init));
