package authz

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"math/rand/v2"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/avrik-ai/core-platform/go/auth"
	"github.com/google/uuid"
)

type eventFixtures struct {
	Format int    `json:"format"`
	Bundle Bundle `json:"bundle"`
	Cases  []struct {
		Name   string `json:"name"`
		Caller *struct {
			Org string `json:"org"`
			App string `json:"app"`
		} `json:"caller"`
		Event struct {
			Org      string `json:"org"`
			App      string `json:"app"`
			Action   string `json:"action"`
			Resource *struct {
				Type string `json:"type"`
				ID   string `json:"id"`
				App  string `json:"app"`
			} `json:"resource"`
			// Details stay raw, so "absent" and values that aren't objects can be told apart.
			Details json.RawMessage `json:"details"`
		} `json:"event"`
		Result struct {
			OK        bool   `json:"ok"`
			Module    string `json:"module"`
			Org       string `json:"org"`
			App       string `json:"app"`
			Canonical string `json:"canonical"`
			Reason    string `json:"reason"`
		} `json:"result"`
	} `json:"cases"`
}

func loadEventFixtures(t *testing.T) eventFixtures {
	t.Helper()
	raw, err := os.ReadFile("testdata/events.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures eventFixtures
	if err := json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	return fixtures
}

// The shared fixtures (SC-002): every case gives the result the console's eventProblem gave.
func TestEventFixtures(t *testing.T) {
	fixtures := loadEventFixtures(t)
	s, err := newSnapshot(&fixtures.Bundle)
	if err != nil {
		t.Fatal(err)
	}
	cases := 0
	for _, c := range fixtures.Cases {
		in := eventInput{org: c.Event.Org, app: c.Event.App, action: c.Event.Action}
		if c.Caller != nil {
			in.caller = &auth.Claims{Subject: userID, SubjectType: "user", Org: c.Caller.Org, App: c.Caller.App}
		}
		if r := c.Event.Resource; r != nil {
			in.resource = &EventResource{Type: r.Type, ID: r.ID, AppID: r.App}
		}
		if len(c.Event.Details) > 0 {
			in.hasDetails = true
			if err := json.Unmarshal(c.Event.Details, &in.details); err != nil {
				t.Fatalf("%s: %v", c.Name, err)
			}
		}
		got, reason := s.checkEvent(in)
		switch {
		case !c.Result.OK && reason != c.Result.Reason:
			t.Errorf("%s: reason %q, the console had %q", c.Name, reason, c.Result.Reason)
		case c.Result.OK && reason != "":
			t.Errorf("%s: refused with %q, the console recorded it", c.Name, reason)
		case c.Result.OK && (got.module != c.Result.Module || got.org != c.Result.Org || got.app != c.Result.App):
			t.Errorf("%s: module %q org %q app %q, the console had %q %q %q", c.Name, got.module, got.org, got.app, c.Result.Module, c.Result.Org, c.Result.App)
		case c.Result.OK && got.canonical != c.Result.Canonical:
			t.Errorf("%s: canonical %q, the console had %q", c.Name, got.canonical, c.Result.Canonical)
		}
		cases++
	}
	if cases < 50 {
		t.Fatalf("only %d cases ran", cases)
	}
}

// Numbers and strings are written as JavaScript writes them, which encoding/json doesn't do for every string.
func TestCanonicalJSONMatchesJavaScript(t *testing.T) {
	tenth := 0.1
	for _, c := range []struct {
		value any
		want  string
	}{
		{float64(1), "1"},
		{1.5, "1.5"},
		{math.Copysign(0, -1), "0"},
		{1e20, "100000000000000000000"},
		{1e21, "1e+21"},
		{1.5e-7, "1.5e-7"},
		{0.000001, "0.000001"},
		{-123.456, "-123.456"},
		{tenth + 0.2, "0.30000000000000004"},
		{"<a>&\u2028\u2029", "\"<a>&\u2028\u2029\""},
		{"\b\f\n\r\t\x00\x1f\x7f\"\\", `"\b\f\n\r\t\u0000\u001f` + "\x7f" + `\"\\"`},
		{map[string]any{"b": []any{map[string]any{"y": 1.0, "x": 2.0}}, "a": nil, "10": true, "9": false}, `{"10":true,"9":false,"a":null,"b":[{"x":2,"y":1}]}`},
	} {
		value, ok := canonicalValue(c.value)
		if !ok {
			t.Fatalf("%v isn't a JSON value", c.value)
		}
		if got := canonicalJSON(value); got != c.want {
			t.Errorf("canonicalJSON(%#v) = %q, want %q", c.value, got, c.want)
		}
	}
}

func eventTestBundle() Bundle {
	bundle := testBundle()
	bundle.Events = []BundleEvent{{ID: "demo:project:export", ResourceTypes: []string{"demo::Project"}}, {ID: "demo:sync:run", ResourceTypes: []string{}}}
	bundle.ResourceTypes = map[string]string{"demo::Project": "app"}
	return bundle
}

func eventAuthorizer(t *testing.T, c *console, dir string, change func(*Options)) *Authorizer {
	t.Helper()
	c.set(eventTestBundle(), `"11.1"`)
	return newTestAuthorizer(t, c, dir, change)
}

var exportEvent = Event{Action: "demo:project:export", Resource: &EventResource{Type: "demo::Project", ID: "p1", AppID: appID}, Details: map[string]any{"rows": 3}}

func reasonOf(t *testing.T, err error) string {
	t.Helper()
	var refused *EventError
	if !errors.As(err, &refused) {
		t.Fatalf("expected an *EventError, got %v", err)
	}
	return refused.Reason
}

func TestRecordEventReturnsAUUIDv7(t *testing.T) {
	c := newConsole(t)
	a := eventAuthorizer(t, c, t.TempDir(), nil)
	id, err := a.RecordEvent(context.Background(), caller, exportEvent)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := uuid.Parse(id)
	if err != nil || parsed.Version() != 7 {
		t.Fatalf("expected a UUIDv7, got %q (%v)", id, err)
	}
	if err := a.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if c.eventCount() != 1 || c.events[id] == nil {
		t.Fatalf("expected the event delivered to /authz/events, got %v", c.events)
	}
	if c.recordCount() != 0 {
		t.Fatalf("an event must not be posted as a decision")
	}
}

func TestRecordEventCallerRules(t *testing.T) {
	c := newConsole(t)
	a := eventAuthorizer(t, c, t.TempDir(), nil)
	defer a.Close(context.Background())
	if _, err := a.RecordEvent(context.Background(), nil, exportEvent); reasonOf(t, err) != "an org is required without a caller" {
		t.Fatalf("got %v", err)
	}
	other := exportEvent
	other.Org = otherID
	if _, err := a.RecordEvent(context.Background(), caller, other); reasonOf(t, err) != "the caller is in another org" {
		t.Fatalf("got %v", err)
	}
	own := exportEvent
	own.Org = orgID
	if _, err := a.RecordEvent(context.Background(), nil, own); err != nil {
		t.Fatalf("a backend may record on its own with an org: %v", err)
	}
	undeclared := exportEvent
	undeclared.Action = "demo:project:read"
	if _, err := a.RecordEvent(context.Background(), caller, undeclared); reasonOf(t, err) != "demo:project:read isn't a declared event" {
		t.Fatalf("got %v", err)
	}
	bad := exportEvent
	bad.Details = map[string]any{"ratio": math.NaN()}
	if _, err := a.RecordEvent(context.Background(), caller, bad); reasonOf(t, err) != "details must hold only JSON values" {
		t.Fatalf("got %v", err)
	}
	secret := exportEvent
	secret.Details = map[string]any{"query": map[string]string{"apiKey": "x"}}
	if _, err := a.RecordEvent(context.Background(), caller, secret); reasonOf(t, err) != "details.query.apiKey: the name looks like a secret" {
		t.Fatalf("got %v", err)
	}
}

func TestRecordEventWithoutAFreshBundle(t *testing.T) {
	c := newConsole(t)
	c.fail.Store(true)
	a := eventAuthorizer(t, c, t.TempDir(), nil)
	defer a.Close(context.Background())
	if _, err := a.RecordEvent(context.Background(), caller, exportEvent); reasonOf(t, err) != "the org isn't available" {
		t.Fatalf("got %v", err)
	}
	// An org the console doesn't know answers 404.
	c.fail.Store(false)
	unknown := &auth.Claims{Subject: userID, SubjectType: "user", Org: otherID}
	if _, err := a.RecordEvent(context.Background(), unknown, exportEvent); reasonOf(t, err) != "the org isn't available" {
		t.Fatalf("got %v", err)
	}
	// A bundle older than MaxStale isn't used.
	if _, err := a.RecordEvent(context.Background(), caller, exportEvent); err != nil {
		t.Fatal(err)
	}
	c.fail.Store(true)
	a.now = func() time.Time { return time.Now().Add(2 * time.Minute) }
	if _, err := a.RecordEvent(context.Background(), caller, exportEvent); reasonOf(t, err) != "the org isn't available" {
		t.Fatalf("got %v", err)
	}
}

type decisionsOnlySink struct{}

func (decisionsOnlySink) Record(context.Context, DecisionRecord) error { return nil }
func (decisionsOnlySink) Close(context.Context) error                  { return nil }

func TestRecordEventNeedsAnEventSink(t *testing.T) {
	c := newConsole(t)
	a := eventAuthorizer(t, c, t.TempDir(), func(o *Options) { o.Audit = decisionsOnlySink{} })
	defer a.Close(context.Background())
	if _, err := a.RecordEvent(context.Background(), caller, exportEvent); reasonOf(t, err) != "the audit sink doesn't accept events" {
		t.Fatalf("got %v", err)
	}
}

type memorySink struct{ lines [][]byte }

func (m *memorySink) Record(context.Context, DecisionRecord) error { return nil }
func (m *memorySink) Close(context.Context) error                  { return nil }
func (m *memorySink) RecordEvent(_ context.Context, line []byte) error {
	m.lines = append(m.lines, line)
	return nil
}

func TestRecordEventWritesThroughACustomEventSink(t *testing.T) {
	c := newConsole(t)
	sink := &memorySink{}
	a := eventAuthorizer(t, c, t.TempDir(), func(o *Options) { o.Audit = sink })
	defer a.Close(context.Background())
	id, err := a.RecordEvent(context.Background(), caller, exportEvent)
	if err != nil {
		t.Fatal(err)
	}
	if len(sink.lines) != 1 || !bytes.Contains(sink.lines[0], []byte(`"id":"`+id+`"`)) || bytes.HasSuffix(sink.lines[0], []byte("\n")) {
		t.Fatalf("expected the line, without a newline, in the sink: %q", sink.lines)
	}
}

func TestRecordEventRefusesWhenTheSpoolIsFull(t *testing.T) {
	c := newConsole(t)
	c.fail.Store(true)
	a := eventAuthorizer(t, c, t.TempDir(), func(o *Options) { o.SpoolMax = 600 })
	defer a.Close(context.Background())
	entry := a.entry(orgID)
	snap, _ := newSnapshot(&c.bundle)
	entry.snapshot, entry.fetched = snap, time.Now()
	var err error
	for range 10 {
		if _, err = a.RecordEvent(context.Background(), caller, exportEvent); err != nil {
			break
		}
	}
	if reasonOf(t, err) != "the decision spool is full because the console can't be reached" {
		t.Fatalf("got %v", err)
	}
	// Decisions share the limit.
	if _, err := a.Authorize(context.Background(), caller, "demo:project:read", project); !errors.Is(err, ErrDenied) || !strings.Contains(err.Error(), "the decision spool is full because the console can't be reached") {
		t.Fatalf("a decision must deny once events fill the spool, got %v", err)
	}
}

// nameWords is event-rules.ts's regular expressions written out; this holds it to them (JavaScript's İ aside).
func TestNameWordsMatchTheRegularExpressions(t *testing.T) {
	boundary := regexp.MustCompile(`([a-z0-9])([A-Z])`)
	separator := regexp.MustCompile(`[^a-z0-9]+`)
	reference := func(name string) []string {
		var words []string
		for _, word := range separator.Split(strings.ToLower(boundary.ReplaceAllString(name, "${1} ${2}")), -1) {
			if word != "" {
				words = append(words, word)
			}
		}
		return words
	}
	names := []string{"", "apiKey", "API_KEY", "aBC", "a1B2C", "tokenHash", "keys_count", "monkey", "x-Token", "ÉtéKey", "Key", "ABCdef", "__", "9Lives", "ﬃToken"}
	random := rand.New(rand.NewPCG(1, 2))
	alphabet := []rune("aZk9_- .éÉK😀Yy0")
	for range 2000 {
		name := make([]rune, random.IntN(12))
		for i := range name {
			name[i] = alphabet[random.IntN(len(alphabet))]
		}
		names = append(names, string(name))
	}
	for _, name := range names {
		if got, want := nameWords(name), reference(name); !slices.Equal(got, want) {
			t.Fatalf("nameWords(%q) = %q, want %q", name, got, want)
		}
	}
	if !sensitiveName("İtoken") || sensitiveName("keyId") || !sensitiveName("emailKey") {
		t.Fatal("sensitiveName")
	}
}
