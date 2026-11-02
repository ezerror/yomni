import { afterEach } from "vitest";
import { createRunOwnerFixture } from "./run-owner";
export { builtSource } from "./run-owner";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
export async function runOwnerFixture(
  options: Parameters<typeof createRunOwnerFixture>[0] = {},
) {
  const fixture = await createRunOwnerFixture(options);
  cleanup.push(fixture.close);
  return fixture;
}
