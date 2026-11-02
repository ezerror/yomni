export declare const supportProviderKinds: Readonly<
  Record<string, readonly [string, string, readonly (readonly string[])[]]>
>;
export declare function hasAgentSupportProvider(declaration: {
  provides?: Readonly<Record<string, { contract: string }>>;
}): boolean;
export declare function inferAgentSupportMetadata<T extends object>(
  owner: string,
  declaration: T,
): T;
export declare function publishAgentSupportMetadata<T extends object>(owner: string, declaration: T): T;
