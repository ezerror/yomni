/** Runtime entry compiled from the MIT sources in vendor/liquid-glass. */
export function sweepPage(options: {
  at: { x: number; y: number };
  from: "center";
  work: Promise<void>;
  change(): void;
  colors: string[];
}): boolean;
