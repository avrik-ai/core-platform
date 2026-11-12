package authz

import (
	"context"
	"strings"
	"testing"
	"time"
)

// Feature 009: the bundle's licenseKeys, and the license gate on the Authorizer's clock with its reason recorded.
func TestLicenseKeysAndGate(t *testing.T) {
	c := newConsole(t)
	bundle := testBundle()
	bundle.LicenseKeys = []string{"org.key.text", "installation.key.text"}
	bundle.PaidModules = []string{"demo"}
	readOnlyAt := "2030-01-01T00:00:00Z"
	lockedAt := "2030-02-01T00:00:00Z"
	bundle.Entitlements = map[string]*string{"demo": &readOnlyAt}
	bundle.Licensing = map[string]BundleLicensing{"demo": {ReadOnlyAt: &readOnlyAt, LockedAt: &lockedAt}}
	c.set(bundle, `"9.1"`)
	dir := t.TempDir()
	a := newTestAuthorizer(t, c, dir, nil)

	keys, err := a.LicenseKeys(context.Background(), orgID)
	if err != nil || strings.Join(keys, ",") != "org.key.text,installation.key.text" {
		t.Fatalf("license keys: %v %v", keys, err)
	}

	before := time.Date(2029, 12, 1, 0, 0, 0, 0, time.UTC)
	a.now = func() time.Time { return before }
	if d, err := a.Authorize(context.Background(), caller, "demo:project:read", project); err != nil || !d.Allowed {
		t.Fatalf("expected allow before read-only: %+v %v", d, err)
	}
	// From the read-only start, an action without a read level is refused, and the record says why.
	after := time.Date(2030, 1, 2, 0, 0, 0, 0, time.UTC)
	a.now = func() time.Time { return after }
	if d, err := a.Authorize(context.Background(), caller, "demo:project:read", project); err != nil || d.Allowed {
		t.Fatalf("expected a read-only refusal: %+v %v", d, err)
	}
	if err := a.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	found := false
	for _, record := range c.records {
		if strings.Contains(string(record), `"error":"module-read-only"`) {
			found = true
		}
	}
	if !found {
		t.Fatalf("no decision record had the module-read-only reason: %v", c.records)
	}
}

// A bundle whose licensing changes by time is fetched whole once that time passes, though its version is unchanged.
func TestLicensingRefreshAt(t *testing.T) {
	c := newConsole(t)
	bundle := testBundle()
	refreshAt := "2030-01-01T00:00:00Z"
	bundle.LicensingRefreshAt = &refreshAt
	c.set(bundle, `"9.2"`)
	a := newTestAuthorizer(t, c, t.TempDir(), nil)
	defer a.Close(context.Background())
	a.now = func() time.Time { return time.Date(2029, 12, 31, 0, 0, 0, 0, time.UTC) }
	if _, err := a.Authorize(context.Background(), caller, "demo:project:read", project); err != nil {
		t.Fatal(err)
	}
	a.now = func() time.Time { return time.Date(2029, 12, 31, 0, 0, 2, 0, time.UTC) }
	if _, err := a.Authorize(context.Background(), caller, "demo:project:read", project); err != nil {
		t.Fatal(err)
	}
	settled(a, orgID)
	if c.notModded.Load() == 0 {
		t.Fatal("before the refresh time, the bundle should revalidate with a 304")
	}
	before := c.notModded.Load()
	a.now = func() time.Time { return time.Date(2030, 1, 1, 0, 0, 2, 0, time.UTC) }
	if _, err := a.Authorize(context.Background(), caller, "demo:project:read", project); err != nil {
		t.Fatal(err)
	}
	if c.notModded.Load() != before {
		t.Fatal("after the refresh time, the bundle should be fetched whole, not revalidated")
	}
}
