package trust

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

type fixtures struct {
	Now        int64  `json:"now"`
	RootPublic string `json:"rootPublic"`
	BundleKey  string `json:"bundleKey"`
	Backend    struct {
		ID       string `json:"id"`
		SeedByte byte   `json:"seedByte"`
		Public   string `json:"public"`
	} `json:"backend"`
	Manifest struct {
		KeyVersion int    `json:"keyVersion"`
		Body       string `json:"body"`
		Signature  string `json:"signature"`
	} `json:"manifest"`
	Bundle struct {
		OrgID      string `json:"orgId"`
		Version    int64  `json:"version"`
		KeyVersion int    `json:"keyVersion"`
		Nonce      string `json:"nonce"`
		Payload    string `json:"payload"`
		Signature  string `json:"signature"`
	} `json:"bundle"`
	BundlePlaintext string `json:"bundlePlaintext"`
	Keys            struct {
		Version    int64  `json:"version"`
		KeyVersion int    `json:"keyVersion"`
		JWKS       string `json:"jwks"`
		Signature  string `json:"signature"`
	} `json:"keys"`
	Batches []struct {
		BackendID string `json:"backendId"`
		Stream    string `json:"stream"`
		Batch     int64  `json:"batch"`
		Kind      string `json:"kind"`
		Previous  string `json:"previous"`
		Payload   string `json:"payload"`
		Signature string `json:"signature"`
	} `json:"batches"`
}

func load(t *testing.T) (fixtures, *Secrets) {
	t.Helper()
	text, err := os.ReadFile("testdata/published.json")
	if err != nil {
		t.Fatal(err)
	}
	var f fixtures
	if err := json.Unmarshal(text, &f); err != nil {
		t.Fatal(err)
	}
	seed := bytes.Repeat([]byte{f.Backend.SeedByte}, ed25519.SeedSize)
	secrets, err := ParseSecrets(f.Backend.ID, "cbs1."+b64.EncodeToString(seed), f.BundleKey, f.RootPublic)
	if err != nil {
		t.Fatal(err)
	}
	return f, secrets
}

func (f fixtures) manifestRow() ManifestRow {
	return ManifestRow{KeyVersion: f.Manifest.KeyVersion, Body: f.Manifest.Body, Signature: f.Manifest.Signature}
}

func (f fixtures) bundleRow() BundleRow {
	b := f.Bundle
	return BundleRow{OrgID: b.OrgID, Version: b.Version, KeyVersion: b.KeyVersion, Nonce: b.Nonce, Payload: b.Payload, Signature: b.Signature}
}

// flip changes one character of a base64url or text value.
func flip(value string, at int) string {
	runes := []byte(value)
	if runes[at] == 'A' {
		runes[at] = 'B'
	} else {
		runes[at] = 'A'
	}
	return string(runes)
}

func TestAcceptsWhatTheConsolePublished(t *testing.T) {
	f, secrets := load(t)
	now := time.UnixMilli(f.Now)
	manifest, err := VerifyManifest(secrets.RootKeys, f.manifestRow(), now, nil)
	if err != nil {
		t.Fatal(err)
	}
	entry := manifest.Orgs[f.Bundle.OrgID]
	if entry.Version != f.Bundle.Version || entry.Locked {
		t.Fatalf("manifest entry %+v", entry)
	}
	plain, err := OpenBundle(secrets, f.bundleRow(), entry)
	if err != nil {
		t.Fatal(err)
	}
	if string(plain) != f.BundlePlaintext {
		t.Fatal("the bundle decrypted to something else")
	}
	k := f.Keys
	if err := VerifyKeys(secrets.RootKeys, KeysRow{Version: k.Version, KeyVersion: k.KeyVersion, JWKS: k.JWKS, Signature: k.Signature}, manifest.Keys); err != nil {
		t.Fatal(err)
	}
}

func TestRefusesAChangedByte(t *testing.T) {
	f, secrets := load(t)
	now := time.UnixMilli(f.Now)
	row := f.manifestRow()
	row.Body = strings.Replace(row.Body, `"locked":true`, `"locked":false`, 1)
	if _, err := VerifyManifest(secrets.RootKeys, row, now, nil); !errors.Is(err, ErrTampered) {
		t.Fatalf("an edited manifest: %v", err)
	}
	row = f.manifestRow()
	row.Signature = flip(row.Signature, 10)
	if _, err := VerifyManifest(secrets.RootKeys, row, now, nil); !errors.Is(err, ErrTampered) {
		t.Fatalf("a changed signature: %v", err)
	}
	for _, change := range []func(*BundleRow){
		func(b *BundleRow) { b.Payload = flip(b.Payload, 20) },
		func(b *BundleRow) { b.Nonce = flip(b.Nonce, 2) },
		func(b *BundleRow) { b.Signature = flip(b.Signature, 5) },
		func(b *BundleRow) { b.OrgID = "01950000-0000-7000-8000-00000000dead" },
		func(b *BundleRow) { b.Version++ },
	} {
		bundle := f.bundleRow()
		change(&bundle)
		if _, err := OpenBundle(secrets, bundle, OrgEntry{Version: bundle.Version, Bundle: Link(f.Bundle.Signature)}); !errors.Is(err, ErrTampered) {
			t.Fatalf("a changed bundle: %v", err)
		}
	}
	// A bundle whose version isn't the one the manifest names, and a genuine bundle that isn't the one it names.
	entry := OrgEntry{Version: f.Bundle.Version, Bundle: Link(f.Bundle.Signature)}
	if _, err := OpenBundle(secrets, f.bundleRow(), OrgEntry{Version: f.Bundle.Version + 1, Bundle: entry.Bundle}); !errors.Is(err, ErrTampered) {
		t.Fatalf("an older bundle: %v", err)
	}
	if _, err := OpenBundle(secrets, f.bundleRow(), OrgEntry{Version: f.Bundle.Version, Bundle: strings.Repeat("0", 64)}); !errors.Is(err, ErrTampered) {
		t.Fatalf("a bundle the manifest doesn't name: %v", err)
	}
	k := f.Keys
	var set map[string][]map[string]string
	_ = json.Unmarshal([]byte(k.JWKS), &set)
	set["keys"] = append(set["keys"], map[string]string{"kty": "OKP", "crv": "Ed25519", "x": "AAAA", "kid": "added"})
	added, _ := json.Marshal(set)
	if err := VerifyKeys(secrets.RootKeys, KeysRow{Version: k.Version, KeyVersion: k.KeyVersion, JWKS: string(added), Signature: k.Signature}, k.Version); !errors.Is(err, ErrTampered) {
		t.Fatalf("a key set with a key added: %v", err)
	}
}

func TestRefusesAnotherKeysSignature(t *testing.T) {
	f, _ := load(t)
	other := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{9}, 32)).Public().(ed25519.PublicKey)
	roots := map[int]ed25519.PublicKey{1: other}
	if _, err := VerifyManifest(roots, f.manifestRow(), time.UnixMilli(f.Now), nil); !errors.Is(err, ErrTampered) {
		t.Fatalf("signed by another key: %v", err)
	}
}

func TestFreshness(t *testing.T) {
	f, secrets := load(t)
	issued := time.UnixMilli(f.Now)
	expires := issued.Add(5 * time.Minute)
	// 60 seconds of clock difference either way.
	for _, now := range []time.Time{issued.Add(-59 * time.Second), expires.Add(59 * time.Second)} {
		if _, err := VerifyManifest(secrets.RootKeys, f.manifestRow(), now, nil); err != nil {
			t.Fatalf("at %s: %v", now, err)
		}
	}
	if _, err := VerifyManifest(secrets.RootKeys, f.manifestRow(), issued.Add(-61*time.Second), nil); !errors.Is(err, ErrTampered) {
		t.Fatalf("issued in the future: %v", err)
	}
	if _, err := VerifyManifest(secrets.RootKeys, f.manifestRow(), expires.Add(61*time.Second), nil); !errors.Is(err, ErrStale) {
		t.Fatalf("expired: %v", err)
	}
	newer := &Manifest{Issued: f.Now + 1}
	if _, err := VerifyManifest(secrets.RootKeys, f.manifestRow(), issued, newer); !errors.Is(err, ErrStale) {
		t.Fatalf("older than one already read: %v", err)
	}
}

func TestSignsBatchesAsTheConsoleExpects(t *testing.T) {
	f, secrets := load(t)
	if got := "cpb1." + b64.EncodeToString(secrets.SigningKey.Public().(ed25519.PublicKey)); got != f.Backend.Public {
		t.Fatalf("public key %s, want %s", got, f.Backend.Public)
	}
	previous := FirstPrevious
	for _, want := range f.Batches {
		if want.Previous != previous {
			t.Fatalf("batch %d's previous %s, want %s", want.Batch, want.Previous, previous)
		}
		got := SignBatch(secrets, want.Stream, want.Batch, want.Kind, previous, want.Payload)
		if got.Signature != want.Signature {
			t.Fatalf("batch %d's signature differs", want.Batch)
		}
		previous = Link(got.Signature)
	}
}

func TestParsesSettings(t *testing.T) {
	f, _ := load(t)
	for _, bad := range [][4]string{
		{"not-an-id", "cbs1." + strings.Repeat("A", 43), f.BundleKey, f.RootPublic},
		{f.Backend.ID, "cbs1.short", f.BundleKey, f.RootPublic},
		{f.Backend.ID, "cbs1." + strings.Repeat("A", 43), "", f.RootPublic},
		{f.Backend.ID, "cbs1." + strings.Repeat("A", 43), f.BundleKey, "cpp1.x.y"},
	} {
		if _, err := ParseSecrets(bad[0], bad[1], bad[2], bad[3]); err == nil {
			t.Fatalf("accepted %v", bad)
		}
	}
	roots, err := ParseRootKeys(f.RootPublic + ", " + strings.Replace(f.RootPublic, "cpp1.1.", "cpp1.2.", 1))
	if err != nil || len(roots) != 2 {
		t.Fatalf("a list of two: %v %d", err, len(roots))
	}
}
