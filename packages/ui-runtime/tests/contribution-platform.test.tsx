import { expect, it, vi } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ApplicationPlatform } from "@anypal/contracts/platform-window";
import type { PluginSlotComponentApi } from "@anypal/contracts";
import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import {
  contributionPlatform,
  loadContributionComponent,
} from "../src/contribution-platform";

vi.mock("@anypal/ui/plugin-module", () => ({
  loadPluginComponent: vi.fn(async (_source, _name, platform) => {
    const fixed = platform;
    return function Content({ children }: React.PropsWithChildren) {
      const actual = useApplicationPlatform();
      return (
        <section
          data-matches={String(actual === fixed)}
          data-owner={(actual.services as { owner?: string }).owner}
        >
          {children}
        </section>
      );
    };
  }),
}));

it("keeps simultaneous contribution providers separate and local React props out of transport", async () => {
  const parent = {
    services: {},
    ui: { slotCall: vi.fn() },
  } as unknown as ApplicationPlatform;
  const makeApi = (owner: string) =>
    ({
      services: { owner, call: vi.fn() },
      slots: { call: vi.fn(async () => owner) },
    }) as unknown as PluginSlotComponentApi;
  const a = makeApi("alpha"),
    b = makeApi("beta");
  const [A, B] = await Promise.all([
    loadContributionComponent("a", "default", parent, a),
    loadContributionComponent("b", "default", parent, b),
  ]);
  const html = renderToStaticMarkup(
    <>
      <A>
        <b>Alpha layout</b>
      </A>
      <B>
        <b>Beta layout</b>
      </B>
    </>,
  );
  expect(html).toContain(
    'data-matches="true" data-owner="alpha"><b>Alpha layout</b>',
  );
  expect(html).toContain(
    'data-matches="true" data-owner="beta"><b>Beta layout</b>',
  );
  const platform = contributionPlatform(parent, a);
  const request = {
    operation: "mount" as const,
    slot: "alpha.child",
    context: {},
  };
  await expect(
    platform.ui.slotCall({ slot: "alpha.child", locale: "en", request }),
  ).resolves.toBe("alpha");
  expect(a.slots.call).toHaveBeenCalledWith(request);
  expect(parent.ui.slotCall).not.toHaveBeenCalled();
  expect(a.services.call).not.toHaveBeenCalled();
});
