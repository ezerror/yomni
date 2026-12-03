/** Shared by appearance settings and welcome surfaces; IDs are persisted, images are not. */
export const welcomeBackgrounds = [
  {
    id: "clouds-and-swallows",
    name: "Clouds and swallows",
    zh: "云间飞鸟",
    image: new URL("./backgrounds/clouds-and-swallows.webp", import.meta.url).href,
    tone: "light",
  },
  {
    id: "apricot-watercolor",
    name: "Apricot watercolor",
    zh: "暖杏水彩",
    image: new URL("./backgrounds/apricot-watercolor.webp", import.meta.url).href,
    tone: "light",
  },
  {
    id: "mint-botanical",
    name: "Mint botanical",
    zh: "薄荷植物",
    image: new URL("./backgrounds/mint-botanical.webp", import.meta.url).href,
    tone: "light",
  },
  {
    id: "plum-night",
    name: "Plum night",
    zh: "暮紫星空",
    image: new URL("./backgrounds/plum-night.webp", import.meta.url).href,
    tone: "dark",
  },
  {
    id: "terracotta-geometry",
    name: "Terracotta geometry",
    zh: "陶土几何",
    image: new URL("./backgrounds/terracotta-geometry.webp", import.meta.url).href,
    tone: "light",
  },
  {
    id: "monochrome-ink",
    name: "Ink landscape",
    zh: "黑白水墨",
    image: new URL("./backgrounds/monochrome-ink.webp", import.meta.url).href,
    tone: "light",
  },
] as const;

export type WelcomeBackgroundId =
  | "none"
  | (typeof welcomeBackgrounds)[number]["id"];

export function welcomeBackground(id: unknown) {
  return welcomeBackgrounds.find((background) => background.id === id);
}

export function normalizeWelcomeBackground(id: unknown): WelcomeBackgroundId {
  return welcomeBackground(id)?.id ?? "none";
}
