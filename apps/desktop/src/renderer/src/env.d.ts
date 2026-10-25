/// <reference types="vite/client" />

import type { DesktopApi } from "@anypal/contracts";

declare global {
  interface Window {
    readonly pal: DesktopApi;
  }
}

export {};
