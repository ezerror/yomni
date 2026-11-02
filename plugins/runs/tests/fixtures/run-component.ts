import { RunService } from "../../src/run-service";
import { defaultAgentFactory } from "../../../../tools/test-fixtures/default-agent";

/** Component fault tests use the sole owner implementation and the built default agent. */
export function createRunComponent(
  ...args: ConstructorParameters<typeof RunService>
) {
  args[11] ??= defaultAgentFactory;
  if (args[5]) {
    const executor = args[5] as NonNullable<(typeof args)[5]> & {
      open?: () => Promise<void>;
      closeRun?: () => Promise<void>;
    };
    executor.open ??= async () => {};
    executor.closeRun ??= async () => {};
  }
  return new RunService(...args);
}
