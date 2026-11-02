export declare function inferToolProviderMetadata<T extends object>(
  owner: string,
  declaration: T,
): T & {
  tools?: readonly unknown[];
  provides: Record<
    string,
    { contract: string; apiVersion: number; transport?: "reference" | "clone" }
  >;
  declarations: {
    provides: {
      access: readonly import("@anypal/contracts").PluginAccessDefinition[];
    };
  };
};
export declare function hasToolProvider(declaration: {
  provides?: Readonly<Record<string, { contract: string }>>;
}): boolean;
