import { z } from "zod";
import type { PluginContext } from "@anypal/contracts/plugin";

export interface SecretCodec {
  encrypt(value: string): Promise<string>;
  decrypt(ciphertext: string): Promise<string>;
}
/** The owner persists ciphertext; an optional platform provider performs OS encryption only. */
export function secretCodec(host: PluginContext): SecretCodec {
  const call = (method: string, input: unknown) => {
    const service = host.services?.secureStorage;
    if (!service)
      throw new Error(
        "Enable a secure-storage provider to use connector credentials",
      );
    return service.call(method, input);
  };
  return {
    async encrypt(value) {
      if (
        !z
          .object({ available: z.boolean() })
          .strict()
          .parse(await call("status", {})).available
      )
        throw new Error(
          "Configure the system credential store to save connector credentials",
        );
      return z
        .object({ ciphertext: z.string().min(1) })
        .strict()
        .parse(await call("encrypt", { value })).ciphertext;
    },
    async decrypt(ciphertext) {
      return z
        .object({ value: z.string() })
        .strict()
        .parse(await call("decrypt", { ciphertext })).value;
    },
  };
}
