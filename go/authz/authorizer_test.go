package authz

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/avrik-ai/core-platform/go/auth"
)

const (
	orgID   = "11111111-1111-7111-8111-111111111111"
	appID   = "22222222-2222-7222-8222-222222222222"
	userID  = "33333333-3333-7333-8333-333333333333"
	otherID = "44444444-4444-7444-8444-444444444444"
	roleID  = "55555555-5555-7555-8555-555555555555"
	setID   = "66666666-6666-7666-8666-666666666666"
)

// testBundle allows userID to read demo projects through one role; suspended users are listed when asked.
func testBundle(suspended ...string) Bundle {
	return Bundle{
		Format:         1,
		Org:            orgID,
		Version:        "1.1",
		Policies:       map[string]string{"read": `permit (principal in platform::PermissionSet::"` + setID + `", action in platform::Action::"demo:project:read", resource is demo::Project);`},
		PermissionSets: map[string][]string{setID: {"read"}},
		Roles:          map[string][]string{roleID: {setID}},
		Assignments:    []BundleAssignment{{ID: "a1", Role: roleID, User: userID}},
		Teams:          map[string][]string{},
		Apps:           []string{appID},
		AppModules:     map[string][]string{appID: {"demo"}},
		Disabled:       BundleDisabled{Users: suspended},
		Actions:        []BundleAction{{ID: "demo:project:read", Parents: []string{"demo:project:*"}}, {ID: "demo:project:*", Parents: []string{"demo:*"}}, {ID: "demo:*"}},
		Labels:         BundleLabels{Policies: map[string]PolicyLabel{"read": {Kind: "rule", PermissionSetID: setID, PermissionSet: "Readers", Rule: "Allow: View projects"}}, Roles: map[string]string{roleID: "Reader"}},
	}
}

type console struct {
	*httptest.Server
	mu        sync.Mutex
	bundle    Bundle
	etag      string
	fail      atomic.Bool
	fetches   atomic.Int32
	notModded atomic.Int32
	records   map[string]json.RawMessage
}

func newConsole(t *testing.T) *console {
	c := &console{bundle: testBundle(), etag: `"1.1"`, records: map[string]json.RawMessage{}}
	c.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer acb_testtest_0123456789abcdef0123456789abcdef" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if c.fail.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		switch {
		case strings.HasSuffix(r.URL.Path, "/authz/bundles/"+orgID):
			c.fetches.Add(1)
			if r.Header.Get("If-None-Match") == c.etag {
				c.notModded.Add(1)
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.Header().Set("ETag", c.etag)
			_ = json.NewEncoder(w).Encode(c.bundle)
		case strings.HasSuffix(r.URL.Path, "/authz/decisions"):
			var body struct{ Records []json.RawMessage }
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &body)
			for _, record := range body.Records {
				var head struct{ ID string }
				_ = json.Unmarshal(record, &head)
				c.records[head.ID] = record // stored once per id, as the console does
			}
			w.WriteHeader(http.StatusAccepted)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(c.Close)
	return c
}

func (c *console) recordCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.records)
}

func (c *console) set(bundle Bundle, etag string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.bundle, c.etag = bundle, etag
}

const credential = "acb_testtest_0123456789abcdef0123456789abcdef"

func quiet() *log.Logger { return log.New(io.Discard, "", 0) }

func newTestAuthorizer(t *testing.T, c *console, dir string, change func(*Options)) *Authorizer {
	t.Helper()
	opts := Options{BaseURL: c.URL, Credential: credential, SpoolDir: dir, Logger: quiet(), Refresh: time.Second}
	if change != nil {
		change(&opts)
	}
	a, err := NewAuthorizer(context.Background(), opts)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

var caller = &auth.Claims{Subject: userID, SubjectType: "user", Org: orgID}
var project = Resource{Type: "demo::Project", ID: "p1", AppID: appID}

func TestAuthorizeAndRefresh(t *testing.T) {
	c := newConsole(t)
	a := newTestAuthorizer(t, c, t.TempDir(), nil)
	defer a.Close(context.Background())
	decision, err := a.Authorize(context.Background(), caller, "demo:project:read", project)
	if err != nil || !decision.Allowed {
		t.Fatalf("expected allow, got %+v %v", decision, err)
	}
	if len(decision.Reasons) != 1 || decision.Reasons[0].Role != "Reader" || decision.Reasons[0].PermissionSet != "Readers" {
		t.Fatalf("reasons: %+v", decision.Reasons)
	}
	// An unchanged bundle revalidates with a 304 and isn't reloaded.
	a.now = func() time.Time { return time.Now().Add(2 * time.Second) }
	if _, err := a.Authorize(context.Background(), caller, "demo:project:read", project); err != nil {
		t.Fatal(err)
	}
	if c.notModded.Load() == 0 {
		t.Fatal("expected a 304 revalidation")
	}
	// A change applies at the next refresh.
	removed := testBundle()
	removed.Assignments = nil
	c.set(removed, `"2.1"`)
	a.now = func() time.Time { return time.Now().Add(4 * time.Second) }
	decision, err = a.Authorize(context.Background(), caller, "demo:project:read", project)
	if err != nil || decision.Allowed {
		t.Fatalf("expected the change to apply: %+v %v", decision, err)
	}
}

func TestFailClosed(t *testing.T) {
	c := newConsole(t)
	c.fail.Store(true)
	a := newTestAuthorizer(t, c, t.TempDir(), nil)
	defer a.Close(context.Background())
	if _, err := a.Authorize(context.Background(), caller, "demo:project:read", project); !errors.Is(err, ErrDenied) {
		t.Fatalf("no bundle must deny, got %v", err)
	}
	c.fail.Store(false)
	if d, err := a.Authorize(context.Background(), caller, "demo:project:read", project); err != nil || !d.Allowed {
		t.Fatalf("expected allow once the console answers: %v", err)
	}
	// Refreshes fail from now on: the last bundle is used for at most 60 seconds after it was fetched.
	c.fail.Store(true)
	start := time.Now()
	a.now = func() time.Time { return start.Add(50 * time.Second) }
	if d, err := a.Authorize(context.Background(), caller, "demo:project:read", project); err != nil || !d.Allowed {
		t.Fatalf("a 50-second-old bundle should still be used: %v", err)
	}
	a.now = func() time.Time { return start.Add(61 * time.Second) }
	if _, err := a.Authorize(context.Background(), caller, "demo:project:read", project); !errors.Is(err, ErrDenied) {
		t.Fatalf("a bundle over 60 seconds old must deny, got %v", err)
	}
	for _, opts := range []Options{{MaxStale: 61 * time.Second}, {Refresh: 2 * time.Minute}} {
		opts.BaseURL, opts.Credential, opts.Logger, opts.SpoolDir = c.URL, credential, quiet(), t.TempDir()
		if _, err := NewAuthorizer(context.Background(), opts); err == nil {
			t.Fatal("NewAuthorizer must refuse Refresh or MaxStale over 60 seconds")
		}
	}
}

func TestSuspendedMemberIsDenied(t *testing.T) {
	c := newConsole(t)
	c.set(testBundle(userID), `"3.1"`)
	a := newTestAuthorizer(t, c, t.TempDir(), nil)
	defer a.Close(context.Background())
	if d, _ := a.Authorize(context.Background(), caller, "demo:project:read", project); d.Allowed {
		t.Fatal("a member listed in disabled.users must be denied")
	}
}

func spoolFiles(dir string) []string {
	files, _ := filepath.Glob(filepath.Join(dir, spoolPrefix+"*.spool"))
	return files
}

func TestSpoolWritesBeforeReturningAndSurvivesACrash(t *testing.T) {
	c := newConsole(t)
	dir := t.TempDir()
	c.fail.Store(true) // the console is down: records stay in the spool
	a := newTestAuthorizer(t, c, dir, nil)
	entry := a.entry(orgID)
	snap, _ := newSnapshot(&c.bundle)
	entry.snapshot, entry.fetched = snap, time.Now()
	if _, err := a.Authorize(context.Background(), caller, "demo:project:read", project); err != nil {
		t.Fatal(err)
	}
	files := spoolFiles(dir)
	if len(files) != 1 {
		t.Fatalf("expected one spool file, got %v", files)
	}
	content, _ := os.ReadFile(files[0])
	if !strings.Contains(string(content), `"action":"demo:project:read"`) {
		t.Fatalf("the record must be on disk when Authorize returns: %q", content)
	}
	// The process "crashes": its lock goes away without sending.
	sink := a.sink.(*spoolSink)
	_ = unlockFile(sink.file)
	_ = sink.file.Close()
	// A new process adopts the file and sends it, and resending the same ids stores each once.
	c.fail.Store(false)
	b := newTestAuthorizer(t, c, dir, nil)
	deadline := time.Now().Add(5 * time.Second)
	for c.recordCount() == 0 && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if c.recordCount() != 1 {
		t.Fatalf("expected the adopted record to be delivered once, got %d", c.recordCount())
	}
	_ = b.Close(context.Background())
	if len(spoolFiles(dir)) != 0 {
		t.Fatalf("spool files left: %v", spoolFiles(dir))
	}
}

func TestSpoolFullOrUnwritableDenies(t *testing.T) {
	c := newConsole(t)
	c.fail.Store(true)
	small := newTestAuthorizer(t, c, t.TempDir(), func(o *Options) { o.SpoolMax = 700 })
	defer small.Close(context.Background())
	entry := small.entry(orgID)
	snap, _ := newSnapshot(&c.bundle)
	entry.snapshot, entry.fetched = snap, time.Now()
	if _, err := small.Authorize(context.Background(), caller, "demo:project:read", project); err != nil {
		t.Fatal(err)
	}
	if _, err := small.Authorize(context.Background(), caller, "demo:project:read", project); !errors.Is(err, ErrDenied) {
		t.Fatalf("a full spool must deny, got %v", err)
	}
	missing := newTestAuthorizer(t, c, filepath.Join(t.TempDir(), "does", "not", "exist"), nil)
	defer missing.Close(context.Background())
	entry = missing.entry(orgID)
	entry.snapshot, entry.fetched = snap, time.Now()
	if _, err := missing.Authorize(context.Background(), caller, "demo:project:read", project); !errors.Is(err, ErrDenied) {
		t.Fatalf("an unwritable spool must deny, got %v", err)
	}
}

func TestGroupCommitAndSharedDirectory(t *testing.T) {
	c := newConsole(t)
	dir := t.TempDir()
	c.fail.Store(true)
	one := newTestAuthorizer(t, c, dir, nil)
	two := newTestAuthorizer(t, c, dir, nil)
	snap, _ := newSnapshot(&c.bundle)
	for _, a := range []*Authorizer{one, two} {
		entry := a.entry(orgID)
		entry.snapshot, entry.fetched = snap, time.Now()
	}
	var wg sync.WaitGroup
	for range 100 {
		wg.Go(func() {
			if _, err := one.Authorize(context.Background(), caller, "demo:project:read", project); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if syncs := one.sink.(*spoolSink).syncs; syncs >= 100 || syncs == 0 {
		t.Fatalf("expected concurrent checks to share fsyncs, got %d for 100 checks", syncs)
	}
	if _, err := two.Authorize(context.Background(), caller, "demo:project:read", project); err != nil {
		t.Fatal(err)
	}
	if files := spoolFiles(dir); len(files) != 2 {
		t.Fatalf("each process writes its own file, got %v", files)
	}
	c.fail.Store(false)
	_ = one.Close(context.Background())
	_ = two.Close(context.Background())
	if c.recordCount() != 101 {
		t.Fatalf("expected 101 records delivered, got %d", c.recordCount())
	}
}

func TestFilterWritesOneRecordPerBatch(t *testing.T) {
	c := newConsole(t)
	a := newTestAuthorizer(t, c, t.TempDir(), nil)
	resources := make([]Resource, 250)
	for i := range resources {
		resources[i] = Resource{Type: "demo::Project", ID: "p", AppID: appID}
	}
	allowed, err := a.Filter(context.Background(), caller, "demo:project:read", resources[:50])
	if err != nil || len(allowed) != 50 || !allowed[0] {
		t.Fatalf("filter: %v %v", allowed, err)
	}
	if _, err := a.Filter(context.Background(), caller, "demo:project:read", resources); err != nil {
		t.Fatal(err)
	}
	_ = a.Close(context.Background())
	if c.recordCount() != 3 {
		t.Fatalf("expected 1 + 2 batch records, got %d", c.recordCount())
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	items := 0
	for _, raw := range c.records {
		var record struct{ Items []json.RawMessage }
		_ = json.Unmarshal(raw, &record)
		items += len(record.Items)
	}
	if items != 300 {
		t.Fatalf("expected 300 items across batches, got %d", items)
	}
}

func TestNotFound(t *testing.T) {
	recorder := httptest.NewRecorder()
	NotFound(recorder)
	if recorder.Code != http.StatusNotFound || recorder.Body.String() != `{"error":"not_found","message":"Not found."}` {
		t.Fatalf("got %d %q", recorder.Code, recorder.Body.String())
	}
}
