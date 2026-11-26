// Command unwrapcheck reads a backend's settings from the environment with trust.EnvSecretsWith, unwrapping wrapped
// values with Vault Transit, and prints the backend's public key and bundle keys as JSON. The console's database test
// (tests/db/trust/key-services.test.ts) runs it against a Vault dev server; it isn't part of the SDK.
package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"

	"github.com/avrik-ai/core-platform/go/trust"
)

func main() {
	secrets, err := trust.EnvSecretsWith(context.Background())
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	bundles := map[int]string{}
	for version, key := range secrets.BundleKeys {
		bundles[version] = base64.RawURLEncoding.EncodeToString(key)
	}
	public := secrets.SigningKey.Public().(ed25519.PublicKey)
	_ = json.NewEncoder(os.Stdout).Encode(map[string]any{
		"public":  base64.RawURLEncoding.EncodeToString(public),
		"bundles": bundles,
	})
}
