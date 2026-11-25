package authz

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/avrik-ai/core-platform/go/trust"
)

// published is the shared fixture the console produced (go/trust/testdata/published.json).
type published struct {
	Now        int64  `json:"now"`
	RootPublic string `json:"rootPublic"`
	BundleKey  string `json:"bundleKey"`
	Backend    struct {
		ID       string `json:"id"`
		SeedByte byte   `json:"seedByte"`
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
	Keys struct {
		Version    int64  `json:"version"`
		KeyVersion int    `json:"keyVersion"`
		JWKS       string `json:"jwks"`
		Signature  string `json:"signature"`
	} `json:"keys"`
}

type memoryStore struct {
	mu          sync.Mutex
	manifestRow *trust.ManifestRow
	bundles     map[string]trust.BundleRow
	keyRow      trust.KeysRow
	batches     []trust.Batch
	failNext    error
	reads       int
}

func (m *memoryStore) manifest(context.Context) (trust.ManifestRow, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.reads++
	if m.manifestRow == nil {
		return trust.ManifestRow{}, errNoRow
	}
	return *m.manifestRow, nil
}

func (m *memoryStore) bundle(_ context.Context, orgID string) (trust.BundleRow, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	row, ok := m.bundles[orgID]
	if !ok {
		return row, trust.ErrTampered
	}
	return row, nil
}

func (m *memoryStore) keys(context.Context) (trust.KeysRow, error) { return m.keyRow, nil }

func (m *memoryStore) insert(_ context.Context, b trust.Batch) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.failNext; err != nil {
		m.failNext = nil
		if errors.Is(err, errDuplicate) {
			m.batches = append(m.batches, b)
		}
		return err
	}
	for _, have := range m.batches {
		if have.Stream == b.Stream && have.Batch == b.Batch {
			return errDuplicate
		}
	}
	m.batches = append(m.batches, b)
	return nil
}

func loadPublished(t *testing.T) (published, *memoryStore, *DatabaseSource) {
	t.Helper()
	text, err := os.ReadFile("../trust/testdata/published.json")
	if err != nil {
		t.Fatal(err)
	}
	var p published
	if err := json.Unmarshal(text, &p); err != nil {
		t.Fatal(err)
	}
	seed := bytes.Repeat([]byte{p.Backend.SeedByte}, ed25519.SeedSize)
	secrets, err := trust.ParseSecrets(p.Backend.ID, "cbs1."+base64.RawURLEncoding.EncodeToString(seed), p.BundleKey, p.RootPublic)
	if err != nil {
		t.Fatal(err)
	}
	b := p.Bundle
	m := &memoryStore{
		manifestRow: &trust.ManifestRow{KeyVersion: p.Manifest.KeyVersion, Body: p.Manifest.Body, Signature: p.Manifest.Signature},
		bundles: map[string]trust.BundleRow{b.OrgID: {
			OrgID: b.OrgID, Version: b.Version, KeyVersion: b.KeyVersion, Nonce: b.Nonce, Payload: b.Payload, Signature: b.Signature,
		}},
		keyRow: trust.KeysRow{Version: p.Keys.Version, KeyVersion: p.Keys.KeyVersion, JWKS: p.Keys.JWKS, Signature: p.Keys.Signature},
	}
	source := newDatabaseSource(m, secrets, DatabaseOptions{Poll: time.Second, Logger: log.New(io.Discard, "", 0)})
	source.now = func() time.Time { return time.UnixMilli(p.Now) }
	return p, m, source
}

func TestDatabaseSourceReadsWhatTheConsolePublished(t *testing.T) {
	p, _, source := loadPublished(t)
	ctx := context.Background()
	result, err := source.fetchBundle(ctx, p.Bundle.OrgID, "")
	if err != nil {
		t.Fatal(err)
	}
	if result.status != http.StatusOK || result.snapshot == nil || result.etag != "7" {
		t.Fatalf("got %+v", result)
	}
	if again, _ := source.fetchBundle(ctx, p.Bundle.OrgID, result.etag); again.status != http.StatusNotModified {
		t.Fatalf("an unchanged bundle: %d", again.status)
	}
	// Locked, or not in the manifest: no bundle, so every check in it denies.
	for _, org := range []string{"01950000-0000-7000-8000-00000000dead", "01950000-0000-7000-8000-00000000beef"} {
		if got, _ := source.fetchBundle(ctx, org, ""); got.status != http.StatusNotFound {
			t.Fatalf("org %s: %d", org, got.status)
		}
	}
	keys, err := source.TokenKeys(ctx)
	if err != nil || !strings.Contains(string(keys), "Ed25519") {
		t.Fatalf("token keys: %v %s", err, keys)
	}
}

func TestDatabaseSourceRefusesWhatDoesntVerify(t *testing.T) {
	p, m, source := loadPublished(t)
	ctx := context.Background()
	row := m.bundles[p.Bundle.OrgID]
	row.Payload = "A" + row.Payload[1:]
	m.bundles[p.Bundle.OrgID] = row
	if _, err := source.fetchBundle(ctx, p.Bundle.OrgID, ""); !errors.Is(err, trust.ErrTampered) {
		t.Fatalf("an altered bundle: %v", err)
	}
	m.keyRow.JWKS = strings.Replace(m.keyRow.JWKS, "Ed25519", "X25519", 1)
	if _, err := source.TokenKeys(ctx); !errors.Is(err, trust.ErrTampered) {
		t.Fatalf("a replaced key set: %v", err)
	}
}

func TestDatabaseSourceKeepsTheLastManifestUntilItExpires(t *testing.T) {
	p, m, source := loadPublished(t)
	ctx := context.Background()
	if _, err := source.Manifest(ctx); err != nil {
		t.Fatal(err)
	}
	// Someone replaces the manifest with one that doesn't verify: the last one stays in use while it lasts.
	m.manifestRow = &trust.ManifestRow{KeyVersion: 1, Body: `{"issued":1,"expires":2,"orgs":{}}`, Signature: m.manifestRow.Signature}
	at := time.UnixMilli(p.Now)
	source.now = func() time.Time { return at.Add(2 * time.Minute) }
	if _, err := source.Manifest(ctx); err != nil {
		t.Fatalf("within its lifetime: %v", err)
	}
	source.now = func() time.Time { return at.Add(7 * time.Minute) }
	if _, err := source.Manifest(ctx); !errors.Is(err, ErrDenied) {
		t.Fatalf("after it expired: %v", err)
	}
	if _, err := source.fetchBundle(ctx, p.Bundle.OrgID, ""); !errors.Is(err, ErrDenied) {
		t.Fatalf("a bundle with no manifest: %v", err)
	}
}

func TestDatabaseSourceSendsSignedLinkedBatches(t *testing.T) {
	_, m, source := loadPublished(t)
	ctx := context.Background()
	if err := source.deliver(ctx, kindDecision, [][]byte{[]byte(`{"id":"a"}`), []byte(`{"id":"b"}`)}); err != nil {
		t.Fatal(err)
	}
	// A failed insert is sent again, byte for byte, before anything new.
	m.failNext = errors.New("connection reset")
	if err := source.deliver(ctx, kindEvent, [][]byte{[]byte(`{"id":"c"}`)}); err == nil {
		t.Fatal("the failure wasn't reported")
	}
	if err := source.deliver(ctx, kindDecision, [][]byte{[]byte(`{"id":"d"}`)}); err != nil {
		t.Fatal(err)
	}
	if len(m.batches) != 3 {
		t.Fatalf("%d batches", len(m.batches))
	}
	previous := trust.FirstPrevious
	for i, b := range m.batches {
		if b.Batch != int64(i+1) || b.Previous != previous || b.Stream != source.stream {
			t.Fatalf("batch %d: %+v", i, b)
		}
		previous = trust.Link(b.Signature)
	}
	if m.batches[0].Payload != `[{"id":"a"},{"id":"b"}]` || m.batches[1].Kind != "events" || m.batches[2].Kind != "decisions" {
		t.Fatalf("payloads %+v", m.batches)
	}
	// An insert that reached the database before its answer was lost counts as delivered.
	m.failNext = errDuplicate
	if err := source.deliver(ctx, kindDecision, [][]byte{[]byte(`{"id":"e"}`)}); err != nil {
		t.Fatal(err)
	}
	if source.batch != 4 {
		t.Fatalf("batch %d", source.batch)
	}
}

func TestAuthorizerWithADatabaseSource(t *testing.T) {
	p, _, source := loadPublished(t)
	source.now = time.Now
	// The fixture's manifest is from 2027; one signed now is needed for a live authorizer, so use a fixed clock source.
	clock := time.UnixMilli(p.Now)
	source.now = func() time.Time { return clock }
	a, err := NewAuthorizer(context.Background(), Options{Source: source, SpoolDir: t.TempDir(), Logger: log.New(io.Discard, "", 0)})
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close(context.Background())
	a.now = func() time.Time { return clock }
	snap, err := a.snapshotFor(context.Background(), p.Bundle.OrgID)
	if err != nil || snap == nil {
		t.Fatalf("snapshot: %v", err)
	}
	if _, err := a.snapshotFor(context.Background(), "01950000-0000-7000-8000-00000000dead"); !errors.Is(err, ErrDenied) {
		t.Fatalf("a locked org: %v", err)
	}
}
