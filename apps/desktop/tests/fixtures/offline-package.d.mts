export function offlineFixture(
  patch?: Record<string, unknown>,
  assets?: Record<string, string | Buffer>,
): Promise<{
  bytes: Buffer;
  sourceBytes: Buffer;
  entry: {
    id: string;
    version: string;
    directory: string;
    packageName: string;
    package: string;
    sha256: string;
    generation: string;
    platform: string;
    arch: string;
    modules: string;
    source: { repository: string; commit: string; dirty: boolean };
  };
}>;
