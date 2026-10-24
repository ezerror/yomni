/// <reference types="vite/client" />

import type { DesktopApi } from "@pal/contracts";

declare global {
  interface Window {
    readonly pal: DesktopApi;
  }
}

export {};
