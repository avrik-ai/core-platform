/**
 * The Go modules, each with its own go.mod and its own release tag `<dir>/vX.Y.Z`: the main module, and the
 * key-service modules that keep cloud SDKs out of it. The local CI and the release script share this list.
 */
export const GO_MODULES = ["go", "go/keyservice/awskms", "go/keyservice/gcpkms", "go/keyservice/azurekv"] as const;

/** Every Go module's release tag for a version. */
export function goTags(version: string): string[] {
  return GO_MODULES.map((dir) => `${dir}/v${version}`);
}
