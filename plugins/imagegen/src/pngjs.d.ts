declare module "pngjs" {
  export const PNG: {
    sync: {
      read(
        data: import("node:buffer").Buffer,
        options?: { checkCRC?: boolean },
      ): { width: number; height: number };
    };
  };
}
