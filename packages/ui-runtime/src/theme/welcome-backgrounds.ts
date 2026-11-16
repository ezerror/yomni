import cloudsAndSwallows from "./backgrounds/clouds-and-swallows.webp";
import apricotWatercolor from "./backgrounds/apricot-watercolor.webp";
import mintBotanical from "./backgrounds/mint-botanical.webp";
import plumNight from "./backgrounds/plum-night.webp";
import terracottaGeometry from "./backgrounds/terracotta-geometry.webp";
import monochromeInk from "./backgrounds/monochrome-ink.webp";

/** Shared by appearance settings and welcome surfaces; IDs are persisted, images are not. */
export const welcomeBackgrounds = [
  {
    id: "clouds-and-swallows",
    name: "Clouds and swallows",
    zh: "云间飞鸟",
    image: cloudsAndSwallows,
    tone: "light",
  },
  {
    id: "apricot-watercolor",
    name: "Apricot watercolor",
    zh: "暖杏水彩",
    image: apricotWatercolor,
    tone: "light",
  },
  {
    id: "mint-botanical",
    name: "Mint botanical",
    zh: "薄荷植物",
    image: mintBotanical,
    tone: "light",
  },
  {
    id: "plum-night",
    name: "Plum night",
    zh: "暮紫星空",
    image: plumNight,
    tone: "dark",
  },
  {
    id: "terracotta-geometry",
    name: "Terracotta geometry",
    zh: "陶土几何",
    image: terracottaGeometry,
    tone: "light",
  },
  {
    id: "monochrome-ink",
    name: "Ink landscape",
    zh: "黑白水墨",
    image: monochromeInk,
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
