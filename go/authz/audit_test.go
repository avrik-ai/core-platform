package authz

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/avrik-ai/core-platform/go/auth"
)

// The module event line (research R8): kind first, the contract's field order, app, principal and resource omitted
// when absent, and details' keys sorted and HTML escaped as encoding/json writes them.
func TestEventLineBytes(t *testing.T) {
	at := time.Date(2026, 11, 14, 10, 0, 0, 123456789, time.FixedZone("EST", -5*3600))
	s, err := newSnapshot(&Bundle{Format: 1, Org: orgID, Apps: []string{appID}, AppModules: map[string][]string{appID: {"demo"}},
		ResourceTypes: map[string]string{"demo::Project": "app"},
		Events:        []BundleEvent{{ID: "demo:project:export", ResourceTypes: []string{"demo::Project"}}, {ID: "demo:sync:run"}}})
	if err != nil {
		t.Fatal(err)
	}
	line := func(who *auth.Claims, event Event) string {
		t.Helper()
		in := eventInput{org: event.Org, caller: who, app: event.App, action: event.Action, resource: event.Resource}
		if event.Details != nil {
			in.details, in.hasDetails = normalizeDetails(event.Details), true
		}
		checked, reason := s.checkEvent(in)
		if reason != "" {
			t.Fatal(reason)
		}
		raw, err := eventLine("019a8000-0000-7000-8000-000000000001", at, who, event, checked)
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	got := line(caller, Event{Action: "demo:project:export", Resource: &EventResource{Type: "demo::Project", ID: "p1", AppID: appID},
		Details: map[string]any{"z": 1, "a": map[string]any{"y": "<b>&\u2028", "x": math.Copysign(0, -1)}, "n": 1.5, "list": []int{2, 1}}})
	want := `{"kind":"module_event","id":"019a8000-0000-7000-8000-000000000001","org":"` + orgID + `","app":"` + appID +
		`","at":"2026-11-14T15:00:00.123456789Z","principal":{"type":"user","id":"` + userID +
		`"},"action":"demo:project:export","resource":{"type":"demo::Project","id":"p1"},"details":{"a":{"x":0,"y":"\u003cb\u003e\u0026\u2028"},"list":[2,1],"n":1.5,"z":1}}`
	if got != want {
		t.Fatalf("event line:\n got %s\nwant %s", got, want)
	}
	got = line(nil, Event{Org: orgID, Action: "demo:sync:run"})
	want = `{"kind":"module_event","id":"019a8000-0000-7000-8000-000000000001","org":"` + orgID + `","at":"2026-11-14T15:00:00.123456789Z","action":"demo:sync:run","details":{}}`
	if got != want {
		t.Fatalf("org-level event line without a caller:\n got %s\nwant %s", got, want)
	}
}

// Decision lines are byte-identical to the ones Go wrote for feature 010 (python/tests/data/go-spool-sample.spool).
func TestDecisionLinesAreUnchanged(t *testing.T) {
	// A copy of python/tests/data/go-spool-sample.spool, inside the module so its tests run where it's downloaded alone.
	raw, err := os.ReadFile("testdata/decision-spool-sample.spool")
	if err != nil {
		t.Fatal(err)
	}
	const (
		sampleOrg  = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e01"
		sampleApp  = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e02"
		sampleUser = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e03"
		sampleSA   = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e04"
	)
	at := time.Date(2026, 11, 12, 10, 30, 0, 123456000, time.UTC)
	records := []DecisionRecord{
		{ID: "019a7b5e-1c00-7000-8000-000000000001", OrgID: sampleOrg, AppID: sampleApp, At: at, PrincipalType: "user", PrincipalID: sampleUser,
			Action: "compliance:policy:update", Resource: Resource{Type: "compliance::Policy", ID: "p-1"}, Allowed: true, Policies: []string{"a", "b"}},
		{ID: "019a7b5e-1c00-7000-8000-000000000002", OrgID: sampleOrg, At: at.Add(-123456 * time.Microsecond), PrincipalType: "service_account", PrincipalID: sampleSA,
			Action: "platform:org:read", Resource: Resource{Type: "platform::Org", ID: sampleOrg}, Error: "module-off"},
		{ID: "019a7b5e-1c00-7000-8000-000000000003", OrgID: sampleOrg, AppID: sampleApp, At: at.Add(500 * time.Millisecond), PrincipalType: "user", PrincipalID: sampleUser,
			Action: "compliance:policy:read", Resource: Resource{Type: "compliance::Policy"}, Policies: []string{"x"}, Items: []DecisionItem{
				{Resource: Resource{Type: "compliance::Policy", ID: `p<1>&"q"`}, Allowed: true, Policies: []string{"x"}},
				{Resource: Resource{Type: "compliance::Policy", ID: "p-é-\u2028"}, Error: "e1: boom\twith\ttabs"},
			}},
		{ID: "019a7b5e-1c00-7000-8000-000000000004", OrgID: sampleOrg, At: at.Truncate(time.Second), PrincipalType: "user", PrincipalID: sampleUser,
			Action: "compliance:policy:delete", Resource: Resource{Type: "compliance::Policy", ID: "p-2"}, Error: strings.Repeat("y", 2100)},
	}
	lines := strings.Split(strings.TrimRight(string(raw), "\n"), "\n")
	if len(lines) != len(records) {
		t.Fatalf("expected %d sample lines, got %d", len(records), len(lines))
	}
	for i, record := range records {
		got, err := json.Marshal(record.wire())
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != lines[i] {
			t.Errorf("decision line %d changed:\n got %s\nwant %s", i, got, lines[i])
		}
	}
}

// spoolMixed spools decisions and events while the console is down, so they're sent in one chunk.
func spoolMixed(t *testing.T, c *console, a *Authorizer, ids ...string) {
	t.Helper()
	entry := a.entry(orgID)
	snap, _ := newSnapshot(&c.bundle)
	entry.snapshot, entry.fetched = snap, time.Now()
	for _, id := range ids {
		if _, err := a.Authorize(context.Background(), caller, "demo:project:read", Resource{Type: "demo::Project", ID: id, AppID: appID}); err != nil {
			t.Fatal(err)
		}
		event := exportEvent
		event.Resource = &EventResource{Type: "demo::Project", ID: id, AppID: appID}
		if _, err := a.RecordEvent(context.Background(), caller, event); err != nil {
			t.Fatal(err)
		}
	}
}

func rejectedLines(t *testing.T, dir string) []string {
	t.Helper()
	files, _ := filepath.Glob(filepath.Join(dir, spoolPrefix+"*.spool.rejected"))
	var lines []string
	for _, file := range files {
		content, _ := os.ReadFile(file)
		lines = append(lines, strings.Split(strings.TrimRight(string(content), "\n"), "\n")...)
	}
	return lines
}

// A chunk with both kinds posts two batches, and each batch's refused indexes go to .rejected with the rest delivered.
func TestMixedChunkPostsTwoBatches(t *testing.T) {
	c := newConsole(t)
	refuseID := func(id string) func(map[string]any) string {
		return func(record map[string]any) string {
			if resource, _ := record["resource"].(map[string]any); resource["id"] == id {
				return "refused " + id
			}
			return ""
		}
	}
	c.refuse = refuseID("p2")
	c.refuseEvent = refuseID("p3")
	dir := t.TempDir()
	c.fail.Store(true)
	a := eventAuthorizer(t, c, dir, nil)
	spoolMixed(t, c, a, "p1", "p2", "p3")
	c.fail.Store(false)
	if err := a.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if c.recordCount() != 2 || c.eventCount() != 2 {
		t.Fatalf("expected two decisions and two events delivered, got %d and %d", c.recordCount(), c.eventCount())
	}
	c.mu.Lock()
	posts := strings.Join(c.posts, ",")
	c.mu.Unlock()
	// The background sender may send part of the spool before Close does, so only the routes are certain. A line
	// posted to the other kind's route would be refused, and set aside below.
	if !strings.Contains(posts, "decisions") || !strings.Contains(posts, "events") {
		t.Fatalf("expected decisions and events each posted to their route: %s", posts)
	}
	rejected := rejectedLines(t, dir)
	if len(rejected) != 2 || strings.Contains(rejected[0], `"kind"`) || !strings.Contains(rejected[0], `"id":"p2"`) ||
		!strings.HasPrefix(rejected[1], `{"kind":"module_event"`) || !strings.Contains(rejected[1], `"id":"p3"`) {
		t.Fatalf("expected the refused decision and the refused event set aside: %q", rejected)
	}
	if files := spoolFiles(dir); len(files) != 0 {
		t.Fatalf("the spool should be empty, got %v", files)
	}
}

// A console without /authz/events (404) has the event lines set aside, and decisions still deliver.
func TestEventsSetAsideWhenTheConsoleDoesntAcceptThem(t *testing.T) {
	c := newConsole(t)
	c.noEvents.Store(true)
	dir := t.TempDir()
	var logged bytes.Buffer
	c.fail.Store(true)
	a := eventAuthorizer(t, c, dir, func(o *Options) { o.Logger = log.New(&logged, "", 0) })
	spoolMixed(t, c, a, "p1", "p2")
	c.fail.Store(false)
	if err := a.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if c.recordCount() != 2 || c.eventCount() != 0 {
		t.Fatalf("expected the decisions delivered and no event, got %d and %d", c.recordCount(), c.eventCount())
	}
	rejected := rejectedLines(t, dir)
	if len(rejected) != 2 || !strings.HasPrefix(rejected[0], `{"kind":"module_event"`) || !strings.HasPrefix(rejected[1], `{"kind":"module_event"`) {
		t.Fatalf("expected both events set aside: %q", rejected)
	}
	if !strings.Contains(logged.String(), "the console doesn't accept module events") {
		t.Fatalf("expected the reason logged: %q", logged.String())
	}
}

// Waiting and set-aside records share the spool's limit: an event is refused with the existing full message.
func TestSetAsideEventsCountTowardTheLimit(t *testing.T) {
	c := newConsole(t)
	c.refuseEvent = func(map[string]any) string { return "the org was removed" }
	a := eventAuthorizer(t, c, t.TempDir(), func(o *Options) { o.SpoolMax = 1500 })
	defer a.Close(context.Background())
	sink := a.sink.(*spoolSink)
	var err error
	for range 20 {
		if _, err = a.RecordEvent(context.Background(), caller, exportEvent); err != nil {
			break
		}
		if ferr := sink.flush(context.Background()); ferr != nil {
			t.Fatal(ferr)
		}
	}
	reason := reasonOf(t, err)
	if !strings.HasPrefix(reason, "the decision spool is full because the console refused the records in ") || !strings.HasSuffix(reason, ".rejected; review them, then remove the file") {
		t.Fatalf("got %q", reason)
	}
}

// A file others can write may have been put in a shared folder by another local user: it's never delivered.
func TestLeavesALeftoverFileOthersCanWrite(t *testing.T) {
	c := newConsole(t)
	dir := t.TempDir()
	planted := filepath.Join(dir, spoolPrefix+"other-host-4242-0123456789ab.spool")
	if err := os.WriteFile(planted, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(planted, 0o666); err != nil {
		t.Fatal(err)
	}
	mine := filepath.Join(dir, spoolPrefix+"other-host-4243-0123456789ab.spool")
	if err := os.WriteFile(mine, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	a := newTestAuthorizer(t, c, dir, nil)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(mine); err != nil {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if err := a.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(mine); err == nil {
		t.Fatal("expected this user's own leftover file to be adopted and removed")
	}
	if _, err := os.Stat(planted); err != nil {
		t.Fatalf("expected the file others can write to be left alone: %v", err)
	}
}

// A leftover file with both kinds, from a process that exited, is adopted and delivered.
func TestAdoptsALeftoverMixedFile(t *testing.T) {
	c := newConsole(t)
	dir := t.TempDir()
	c.fail.Store(true)
	a := eventAuthorizer(t, c, dir, nil)
	spoolMixed(t, c, a, "p1", "p2")
	// The process "crashes": its lock goes away without sending.
	sink := a.sink.(*spoolSink)
	_ = unlockFile(sink.file)
	_ = sink.file.Close()
	c.fail.Store(false)
	b := newTestAuthorizer(t, c, dir, nil)
	deadline := time.Now().Add(5 * time.Second)
	for (c.recordCount() < 2 || c.eventCount() < 2) && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if err := b.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if c.recordCount() != 2 || c.eventCount() != 2 {
		t.Fatalf("expected the adopted file's two decisions and two events delivered, got %d and %d", c.recordCount(), c.eventCount())
	}
	if files := spoolFiles(dir); len(files) != 0 {
		t.Fatalf("spool files left: %v", files)
	}
}
