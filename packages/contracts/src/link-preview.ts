export const LINK_PREVIEW_CONTRACT = {
  contract: "yomni.link-preview.metadata",
  apiVersion: 1,
  transport: "clone",
} as const;
export interface LinkPreview {
  url: string;
  site: string;
  title: string;
  description: string;
  image?: string;
}
