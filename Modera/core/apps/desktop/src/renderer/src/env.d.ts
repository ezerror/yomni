/// <reference types="vite/client" />

import type { DesktopApi } from "@modera/contracts";

declare global {
  interface Window {
    readonly modera: DesktopApi;
  }
}

export {};
