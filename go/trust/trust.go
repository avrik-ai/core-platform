// Package trust reads what the console publishes for backends and signs what they report, as docs/authz.md describes
// ("Backends and the database"). It holds no database code: the authz package's database source uses it.
//
// Every signed message is a list of fields, each its length (4 bytes, big-endian) and its UTF-8 bytes; the first field
// names the format. Bundles are AES-256-GCM, bound to their org and version. The shared fixtures in
// testdata/published.json prove this package, the console and the Python SDK agree byte for byte.
package trust

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	publishedFormat = "core-platform/published/v1"
	inboxFormat     = "core-platform/inbox/v1"
	bundleAADFormat = "core-platform/bundle/v1"
)

// FirstPrevious is the previous link of a stream's first batch.
var FirstPrevious = strings.Repeat("0", 64)

// ClockSkew is how far a backend's clock may differ from the console's.
const ClockSkew = 60 * time.Second

var (
	// ErrTampered means something published doesn't verify: a changed byte, another key's signature, or a version
	// that isn't the one the manifest names.
	ErrTampered = errors.New("trust: published data doesn't verify")
	// ErrStale means the manifest expired, or is older than one already accepted.
	ErrStale = errors.New("trust: published data is stale")
)

var b64 = base64.RawURLEncoding

// Message builds a signed message from its fields.
func Message(fields ...string) []byte {
	size := 0
	for _, field := range fields {
		size += 4 + len(field)
	}
	out := make([]byte, 0, size)
	for _, field := range fields {
		out = binary.BigEndian.AppendUint32(out, uint32(len(field)))
		out = append(out, field...)
	}
	return out
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

// Secrets are what a backend is given by `core-platform trust backend add`.
type Secrets struct {
	BackendID  string
	SigningKey ed25519.PrivateKey
	// BundleKeys and RootKeys are by installation key version.
	BundleKeys map[int][]byte
	RootKeys   map[int]ed25519.PublicKey
}

// EnvSecrets reads CORE_PLATFORM_BACKEND_ID, CORE_PLATFORM_BACKEND_KEY, CORE_PLATFORM_BUNDLE_KEY and
// CORE_PLATFORM_ROOT_PUBLIC_KEY. The last two may list several versions, separated by commas.
func EnvSecrets() (*Secrets, error) {
	return ParseSecrets(os.Getenv("CORE_PLATFORM_BACKEND_ID"), os.Getenv("CORE_PLATFORM_BACKEND_KEY"),
		os.Getenv("CORE_PLATFORM_BUNDLE_KEY"), os.Getenv("CORE_PLATFORM_ROOT_PUBLIC_KEY"))
}

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// ParseSecrets checks and decodes a backend's settings.
func ParseSecrets(backendID, backendKey, bundleKeys, rootKeys string) (*Secrets, error) {
	if !uuidPattern.MatchString(backendID) {
		return nil, errors.New("trust: CORE_PLATFORM_BACKEND_ID must be the id `core-platform trust backend add` printed")
	}
	signing, err := ParseBackendKey(backendKey)
	if err != nil {
		return nil, err
	}
	bundles, err := ParseBundleKeys(bundleKeys)
	if err != nil {
		return nil, err
	}
	roots, err := ParseRootKeys(rootKeys)
	if err != nil {
		return nil, err
	}
	return &Secrets{BackendID: backendID, SigningKey: signing, BundleKeys: bundles, RootKeys: roots}, nil
}

// ParseBackendKey decodes "cbs1.<base64url seed>".
func ParseBackendKey(value string) (ed25519.PrivateKey, error) {
	seed, ok := strings.CutPrefix(strings.TrimSpace(value), "cbs1.")
	raw, err := b64.DecodeString(seed)
	if !ok || err != nil || len(raw) != ed25519.SeedSize {
		return nil, errors.New("trust: CORE_PLATFORM_BACKEND_KEY must be the cbs1.… key `core-platform trust backend add` printed")
	}
	return ed25519.NewKeyFromSeed(raw), nil
}

func versioned(list, prefix, name string, size int) (map[int][]byte, error) {
	out := map[int][]byte{}
	for _, item := range strings.Split(list, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		parts := strings.Split(item, ".")
		version, err := strconv.Atoi(parts[min(1, len(parts)-1)])
		var raw []byte
		if err == nil && len(parts) == 3 && parts[0] == prefix {
			raw, err = b64.DecodeString(parts[2])
		}
		if err != nil || len(parts) != 3 || parts[0] != prefix || len(raw) != size || version < 1 {
			return nil, fmt.Errorf("trust: %s must be %s.<version>.<key> values, separated by commas", name, prefix)
		}
		out[version] = raw
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("trust: %s is required", name)
	}
	return out, nil
}

// ParseBundleKeys decodes "cbk1.<version>.<base64url>" values, separated by commas.
func ParseBundleKeys(list string) (map[int][]byte, error) {
	return versioned(list, "cbk1", "CORE_PLATFORM_BUNDLE_KEY", 32)
}

// ParseRootKeys decodes "cpp1.<version>.<base64url>" values, separated by commas.
func ParseRootKeys(list string) (map[int]ed25519.PublicKey, error) {
	raw, err := versioned(list, "cpp1", "CORE_PLATFORM_ROOT_PUBLIC_KEY", ed25519.PublicKeySize)
	if err != nil {
		return nil, err
	}
	out := map[int]ed25519.PublicKey{}
	for version, key := range raw {
		out[version] = ed25519.PublicKey(key)
	}
	return out, nil
}

func verify(roots map[int]ed25519.PublicKey, version int, message []byte, signature string) bool {
	key, ok := roots[version]
	if !ok {
		return false
	}
	raw, err := b64.DecodeString(signature)
	return err == nil && len(raw) == ed25519.SignatureSize && ed25519.Verify(key, message, raw)
}

// OrgEntry is one org in the manifest.
type OrgEntry struct {
	Version int64 `json:"v"`
	Locked  bool  `json:"locked"`
	// Bundle is the SHA-256 (hex) of the bundle's signature, so only that bundle matches the entry.
	Bundle string `json:"s"`
}

// Manifest is the console's signed list of every org's bundle version.
type Manifest struct {
	Issued   int64               `json:"issued"`
	Expires  int64               `json:"expires"`
	Orgs     map[string]OrgEntry `json:"orgs"`
	Keys     int64               `json:"keys"`
	Backends []string            `json:"backends"`
}

// ManifestRow is the published_manifest row.
type ManifestRow struct {
	KeyVersion int
	Body       string
	Signature  string
}

// VerifyManifest checks the manifest's signature and freshness: issued no later than now plus ClockSkew, not expired
// more than ClockSkew ago, and not older than last (an already accepted manifest, or nil).
func VerifyManifest(roots map[int]ed25519.PublicKey, row ManifestRow, now time.Time, last *Manifest) (*Manifest, error) {
	if !verify(roots, row.KeyVersion, Message(publishedFormat, "manifest", itoa(int64(row.KeyVersion)), row.Body), row.Signature) {
		return nil, fmt.Errorf("%w: the manifest's signature", ErrTampered)
	}
	var manifest Manifest
	if err := json.Unmarshal([]byte(row.Body), &manifest); err != nil {
		return nil, fmt.Errorf("%w: the manifest's body", ErrTampered)
	}
	at := now.UnixMilli()
	skew := ClockSkew.Milliseconds()
	if manifest.Issued > at+skew {
		return nil, fmt.Errorf("%w: the manifest is issued in the future", ErrTampered)
	}
	if at > manifest.Expires+skew {
		return nil, fmt.Errorf("%w: the manifest expired at %s", ErrStale, time.UnixMilli(manifest.Expires).UTC().Format(time.RFC3339))
	}
	if last != nil && manifest.Issued < last.Issued {
		return nil, fmt.Errorf("%w: the manifest is older than one already read", ErrStale)
	}
	return &manifest, nil
}

// BundleRow is a published_bundles row.
type BundleRow struct {
	OrgID      string
	Version    int64
	KeyVersion int
	Nonce      string
	Payload    string
	Signature  string
}

// OpenBundle checks the bundle's signature and that it's the one the manifest's entry names, then decrypts it.
func OpenBundle(secrets *Secrets, row BundleRow, entry OrgEntry) ([]byte, error) {
	want := entry.Version
	message := Message(publishedFormat, "bundle", row.OrgID, itoa(row.Version), itoa(int64(row.KeyVersion)), row.Nonce, row.Payload)
	if !verify(secrets.RootKeys, row.KeyVersion, message, row.Signature) {
		return nil, fmt.Errorf("%w: org %s's bundle signature", ErrTampered, row.OrgID)
	}
	if row.Version != want {
		return nil, fmt.Errorf("%w: org %s's bundle is version %d, the manifest names %d", ErrTampered, row.OrgID, row.Version, want)
	}
	if Link(row.Signature) != entry.Bundle {
		return nil, fmt.Errorf("%w: org %s's bundle isn't the one the manifest names", ErrTampered, row.OrgID)
	}
	key, ok := secrets.BundleKeys[row.KeyVersion]
	if !ok {
		return nil, fmt.Errorf("trust: no bundle key for version %d; add it to CORE_PLATFORM_BUNDLE_KEY", row.KeyVersion)
	}
	nonce, err1 := b64.DecodeString(row.Nonce)
	sealed, err2 := b64.DecodeString(row.Payload)
	block, err3 := aes.NewCipher(key)
	if err1 != nil || err2 != nil || err3 != nil {
		return nil, fmt.Errorf("%w: org %s's bundle encoding", ErrTampered, row.OrgID)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil || len(nonce) != gcm.NonceSize() {
		return nil, fmt.Errorf("%w: org %s's bundle encoding", ErrTampered, row.OrgID)
	}
	plain, err := gcm.Open(nil, nonce, sealed, Message(bundleAADFormat, row.OrgID, itoa(row.Version)))
	if err != nil {
		return nil, fmt.Errorf("%w: org %s's bundle doesn't decrypt", ErrTampered, row.OrgID)
	}
	return plain, nil
}

// KeysRow is the published_keys row.
type KeysRow struct {
	Version    int64
	KeyVersion int
	JWKS       string
	Signature  string
}

// VerifyKeys checks the token key set's signature and that its version is the one the manifest names.
func VerifyKeys(roots map[int]ed25519.PublicKey, row KeysRow, want int64) error {
	message := Message(publishedFormat, "keys", itoa(row.Version), itoa(int64(row.KeyVersion)), row.JWKS)
	if !verify(roots, row.KeyVersion, message, row.Signature) {
		return fmt.Errorf("%w: the token key set's signature", ErrTampered)
	}
	if row.Version != want {
		return fmt.Errorf("%w: the token key set is version %d, the manifest names %d", ErrTampered, row.Version, want)
	}
	return nil
}

// Batch is one audit_inbox row.
type Batch struct {
	BackendID string
	Stream    string
	Batch     int64
	Kind      string
	Previous  string
	Payload   string
	Signature string
}

// SignBatch signs a batch with the backend's key.
func SignBatch(secrets *Secrets, stream string, batch int64, kind, previous, payload string) Batch {
	message := Message(inboxFormat, secrets.BackendID, stream, itoa(batch), kind, previous, payload)
	return Batch{
		BackendID: secrets.BackendID,
		Stream:    stream,
		Batch:     batch,
		Kind:      kind,
		Previous:  previous,
		Payload:   payload,
		Signature: b64.EncodeToString(ed25519.Sign(secrets.SigningKey, message)),
	}
}

// Link is what the next batch's Previous holds: the SHA-256 of this batch's signature, in hex.
func Link(signature string) string {
	sum := sha256.Sum256([]byte(signature))
	return hex.EncodeToString(sum[:])
}
