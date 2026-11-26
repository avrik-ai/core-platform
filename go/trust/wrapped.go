package trust

import (
	"context"
	"crypto/ed25519"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// A wrapped value is a secret held encrypted by a cloud key service: "cpw1.<provider>.<version>.<keyRef>.<ciphertext>",
// with the key reference and the ciphertext in base64url. It goes in the setting its plain value used. Each value is
// bound to what it holds: the reader works out the binding from where it found the value, passes it to the key service
// as associated data, and checks it again inside the plaintext, which is the framed message "core-platform/wrapped/v1",
// binding, secret (base64url). docs/authz.md, "Wrapped secrets", describes it.

const wrappedFormat = "core-platform/wrapped/v1"

// KeyServiceIDs are the key services a wrapped value can name.
var KeyServiceIDs = []string{"aws-kms", "gcp-kms", "azure-key-vault", "vault-transit"}

// ErrKeyUnavailable means a backend's secrets can't be had: a wrapped value the key service refused, one made for
// something else, a key service that can't be reached, or no key service for the provider a value names.
var ErrKeyUnavailable = errors.New("trust: a backend secret is unavailable")

// RetryWindow is how long transient key-service failures are retried at startup.
var RetryWindow = 30 * time.Second

// KeyService decrypts what a key service wrapped. Implementations: VaultTransit, in this package, and the modules
// github.com/avrik-ai/core-platform/go/keyservice/{awskms,gcpkms,azurekv}. An error with a Temporary method that
// returns true is retried at startup; any other refuses at once.
type KeyService interface {
	ID() string
	Decrypt(ctx context.Context, keyRef string, ciphertext []byte, binding string) ([]byte, error)
}

// Bindings name what a wrapped value holds.
func bindingSigning(backendID string) string { return "backend:" + backendID + ":signing" }
func bindingBundle(backendID string, version int) string {
	return "backend:" + backendID + ":bundle:" + strconv.Itoa(version)
}

var wrappedPattern = regexp.MustCompile(`^cpw1\.([a-z][a-z0-9-]{1,30})\.(0|[1-9][0-9]{0,5})\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$`)

type wrappedValue struct {
	provider   string
	version    int
	keyRef     string
	ciphertext []byte
}

func isWrapped(value string) bool { return strings.HasPrefix(strings.TrimSpace(value), "cpw1.") }

func parseWrapped(value, label string) (wrappedValue, error) {
	match := wrappedPattern.FindStringSubmatch(strings.TrimSpace(value))
	if match == nil {
		return wrappedValue{}, fmt.Errorf("%w: %s isn't a wrapped value", ErrKeyUnavailable, label)
	}
	known := false
	for _, id := range KeyServiceIDs {
		known = known || id == match[1]
	}
	if !known {
		return wrappedValue{}, fmt.Errorf("%w: %s names the key service %q, which core-platform doesn't support",
			ErrKeyUnavailable, label, match[1])
	}
	version, _ := strconv.Atoi(match[2])
	keyRef, err1 := b64.DecodeString(match[3])
	ciphertext, err2 := b64.DecodeString(match[4])
	if err1 != nil || err2 != nil || len(keyRef) == 0 || len(ciphertext) == 0 {
		return wrappedValue{}, fmt.Errorf("%w: %s is incomplete", ErrKeyUnavailable, label)
	}
	return wrappedValue{provider: match[1], version: version, keyRef: string(keyRef), ciphertext: ciphertext}, nil
}

// readPlaintext checks a decrypted value's format and binding and returns the 32-byte secret inside.
func readPlaintext(plaintext []byte, binding, label string) ([]byte, error) {
	var fields []string
	offset := 0
	for offset+4 <= len(plaintext) && len(fields) < 4 {
		length := int(binary.BigEndian.Uint32(plaintext[offset:]))
		offset += 4
		if length < 0 || offset+length > len(plaintext) {
			break
		}
		fields = append(fields, string(plaintext[offset:offset+length]))
		offset += length
	}
	if offset != len(plaintext) || len(fields) != 3 || fields[0] != wrappedFormat {
		return nil, fmt.Errorf("%w: %s unwrapped to something that isn't a core-platform secret", ErrKeyUnavailable, label)
	}
	if fields[1] != binding {
		return nil, fmt.Errorf("%w: %s was wrapped for %s, not %s", ErrKeyUnavailable, label, fields[1], binding)
	}
	secret, err := b64.DecodeString(fields[2])
	if err != nil || len(secret) != 32 {
		return nil, fmt.Errorf("%w: %s doesn't hold a 32-byte key", ErrKeyUnavailable, label)
	}
	return secret, nil
}

type temporary interface{ Temporary() bool }

var backoff = []time.Duration{500 * time.Millisecond, time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second}

// unwrap decrypts one value, retrying transient failures until RetryWindow has passed.
func unwrap(ctx context.Context, services map[string]KeyService, value wrappedValue, binding, label string) ([]byte, error) {
	service, ok := services[value.provider]
	if !ok {
		hint := map[string]string{
			"vault-transit":   "set VAULT_ADDR and a way to sign in to Vault",
			"aws-kms":         "import github.com/avrik-ai/core-platform/go/keyservice/awskms and pass awskms.New(ctx) to EnvSecretsWith",
			"gcp-kms":         "import github.com/avrik-ai/core-platform/go/keyservice/gcpkms and pass gcpkms.New(ctx) to EnvSecretsWith",
			"azure-key-vault": "import github.com/avrik-ai/core-platform/go/keyservice/azurekv and pass azurekv.New() to EnvSecretsWith",
		}[value.provider]
		return nil, fmt.Errorf("%w: %s is wrapped by %s, which this backend wasn't given: %s",
			ErrKeyUnavailable, label, value.provider, hint)
	}
	started := time.Now()
	for attempt := 0; ; attempt++ {
		plaintext, err := service.Decrypt(ctx, value.keyRef, value.ciphertext, binding)
		if err == nil {
			return readPlaintext(plaintext, binding, label)
		}
		var t temporary
		transient := errors.As(err, &t) && t.Temporary()
		elapsed := time.Since(started)
		if !transient || elapsed >= RetryWindow {
			after := ""
			if transient {
				after = fmt.Sprintf(" after trying for %d seconds", int(elapsed.Seconds()))
			}
			return nil, fmt.Errorf("%w: %s can't be unwrapped with %s key %s%s: %v",
				ErrKeyUnavailable, label, value.provider, value.keyRef, after, err)
		}
		wait := 8 * time.Second
		if attempt < len(backoff) {
			wait = backoff[attempt]
		}
		wait = min(wait, RetryWindow-elapsed)
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("%w: %s: %v", ErrKeyUnavailable, label, ctx.Err())
		case <-time.After(wait):
		}
	}
}

// EnvSecretsWith reads a backend's settings like EnvSecrets, unwrapping wrapped values once, with the key services
// given. Vault Transit is added from the VAULT_* settings when it isn't given. Errors wrap ErrKeyUnavailable.
func EnvSecretsWith(ctx context.Context, services ...KeyService) (*Secrets, error) {
	return ParseSecretsWith(ctx, os.Getenv("CORE_PLATFORM_BACKEND_ID"), os.Getenv("CORE_PLATFORM_BACKEND_KEY"),
		os.Getenv("CORE_PLATFORM_BUNDLE_KEY"), os.Getenv("CORE_PLATFORM_ROOT_PUBLIC_KEY"), services...)
}

// ParseSecretsWith checks and decodes a backend's settings, plain or wrapped.
func ParseSecretsWith(ctx context.Context, backendID, backendKey, bundleKeys, rootKeys string, services ...KeyService) (*Secrets, error) {
	if !isWrapped(backendKey) && !strings.Contains(bundleKeys, "cpw1.") {
		return ParseSecrets(backendID, backendKey, bundleKeys, rootKeys)
	}
	if !uuidPattern.MatchString(backendID) {
		return nil, errors.New("trust: CORE_PLATFORM_BACKEND_ID must be the id `core-platform trust backend add` printed")
	}
	byID := map[string]KeyService{}
	for _, service := range services {
		byID[service.ID()] = service
	}
	if _, ok := byID["vault-transit"]; !ok && os.Getenv("VAULT_ADDR") != "" {
		byID["vault-transit"] = VaultTransit(os.Getenv)
	}

	var signing ed25519.PrivateKey
	if isWrapped(backendKey) {
		value, err := parseWrapped(backendKey, "CORE_PLATFORM_BACKEND_KEY")
		if err != nil {
			return nil, err
		}
		if value.version != 0 {
			return nil, fmt.Errorf("%w: CORE_PLATFORM_BACKEND_KEY must be a signing key's wrapped value, version 0",
				ErrKeyUnavailable)
		}
		seed, err := unwrap(ctx, byID, value, bindingSigning(backendID), "CORE_PLATFORM_BACKEND_KEY")
		if err != nil {
			return nil, err
		}
		signing = ed25519.NewKeyFromSeed(seed)
	} else {
		key, err := ParseBackendKey(backendKey)
		if err != nil {
			return nil, err
		}
		signing = key
	}

	bundles := map[int][]byte{}
	items := []string{}
	for _, item := range strings.Split(bundleKeys, ",") {
		if item = strings.TrimSpace(item); item != "" {
			items = append(items, item)
		}
	}
	wrapped := 0
	for _, item := range items {
		if isWrapped(item) {
			wrapped++
		}
	}
	switch {
	case wrapped == 0:
		parsed, err := ParseBundleKeys(bundleKeys)
		if err != nil {
			return nil, err
		}
		bundles = parsed
	case wrapped < len(items):
		return nil, fmt.Errorf("%w: CORE_PLATFORM_BUNDLE_KEY mixes wrapped and plain keys", ErrKeyUnavailable)
	default:
		for index, item := range items {
			label := fmt.Sprintf("Bundle key %d in CORE_PLATFORM_BUNDLE_KEY", index+1)
			value, err := parseWrapped(item, label)
			if err != nil {
				return nil, err
			}
			if value.version < 1 {
				return nil, fmt.Errorf("%w: %s has version 0", ErrKeyUnavailable, label)
			}
			if _, seen := bundles[value.version]; seen {
				return nil, fmt.Errorf("%w: CORE_PLATFORM_BUNDLE_KEY has two keys with version %d", ErrKeyUnavailable, value.version)
			}
			secret, err := unwrap(ctx, byID, value, bindingBundle(backendID, value.version), label)
			if err != nil {
				return nil, err
			}
			bundles[value.version] = secret
		}
	}
	roots, err := ParseRootKeys(rootKeys)
	if err != nil {
		return nil, err
	}
	return &Secrets{BackendID: backendID, SigningKey: signing, BundleKeys: bundles, RootKeys: roots}, nil
}
