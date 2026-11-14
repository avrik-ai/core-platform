package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/avrik-ai/core-platform/go/auth"
	"github.com/avrik-ai/core-platform/go/authz"
)

type eventFlags struct {
	base, credential, spool, issuer, token string
	org, app, user, subjectType, callerApp string
	action, resourceType, resourceID       string
	resourceApp, details                   string
	refresh                                time.Duration
	count                                  int
	stdin                                  bool
	spoolMax                               int64
}

// stdinEvent is one event read with -stdin; its fields are those of testdata/events.json's events.
type stdinEvent struct {
	Org      string `json:"org"`
	App      string `json:"app"`
	Action   string `json:"action"`
	Resource *struct {
		Type string `json:"type"`
		ID   string `json:"id"`
		App  string `json:"app"`
	} `json:"resource"`
	Details map[string]any `json:"details"`
}

func fail(err error) {
	emit(map[string]any{"phase": "error", "error": err.Error()})
	os.Exit(1)
}

// caller is the verified token's claims, the claims the flags describe (as the check mode builds them), or nil.
func (f eventFlags) caller(ctx context.Context) *auth.Claims {
	switch {
	case f.token != "":
		issuer := f.issuer
		if issuer == "" {
			issuer = f.base
		}
		verifier, err := auth.NewVerifier(ctx, auth.VerifierOptions{Issuer: issuer})
		if err != nil {
			fail(err)
		}
		claims, err := verifier.Verify(ctx, f.token)
		if err != nil {
			fail(err)
		}
		return claims
	case f.user != "":
		return &auth.Claims{Subject: f.user, SubjectType: f.subjectType, Org: f.org, App: f.callerApp}
	}
	return nil
}

func (f eventFlags) event() authz.Event {
	event := authz.Event{Org: f.org, App: f.app, Action: f.action}
	if f.resourceType != "" {
		event.Resource = &authz.EventResource{Type: f.resourceType, ID: f.resourceID, AppID: f.resourceApp}
	}
	if f.details != "" {
		if err := json.Unmarshal([]byte(f.details), &event.Details); err != nil {
			fail(fmt.Errorf("-details isn't a JSON object: %w", err))
		}
	}
	return event
}

// recordEvents records the events, printing {"phase":"recorded","id"} or {"phase":"refused","reason"} for each, then
// closes the authorizer, which sends the spool, and prints {"phase":"closed","ids"} with every recorded id.
func recordEvents(f eventFlags) {
	ctx := context.Background()
	a, err := authz.NewAuthorizer(ctx, authz.Options{
		BaseURL: f.base, Credential: f.credential, Refresh: f.refresh, SpoolDir: f.spool, SpoolMax: f.spoolMax,
		Logger: log.New(io.Discard, "", 0),
	})
	if err != nil {
		fail(err)
	}
	caller := f.caller(ctx)
	ids := []string{}
	record := func(event authz.Event) {
		id, err := a.RecordEvent(ctx, caller, event)
		var refused *authz.EventError
		switch {
		case errors.As(err, &refused):
			emit(map[string]any{"phase": "refused", "reason": refused.Reason})
		case err != nil:
			emit(map[string]any{"phase": "error", "error": err.Error()})
		default:
			ids = append(ids, id)
			emit(map[string]any{"phase": "recorded", "id": id})
		}
	}
	if f.stdin {
		scanner := bufio.NewScanner(os.Stdin)
		scanner.Buffer(make([]byte, 1<<20), 1<<20)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" {
				continue
			}
			var in stdinEvent
			if err := json.Unmarshal([]byte(line), &in); err != nil {
				emit(map[string]any{"phase": "error", "error": "the line isn't an event: " + err.Error()})
				continue
			}
			event := authz.Event{Org: in.Org, App: in.App, Action: in.Action, Details: in.Details}
			if in.Resource != nil {
				event.Resource = &authz.EventResource{Type: in.Resource.Type, ID: in.Resource.ID, AppID: in.Resource.App}
			}
			record(event)
		}
	} else {
		event := f.event()
		for range f.count {
			record(event)
		}
	}
	closed := map[string]any{"phase": "closed", "ids": ids}
	if err := a.Close(ctx); err != nil {
		closed["error"] = err.Error()
	}
	emit(closed)
}

// The sample's org, App, user and service account, as in the decision sample (python/tests/test_records.py).
const (
	sampleOrg  = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e01"
	sampleApp  = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e02"
	sampleUser = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e03"
	sampleSA   = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e04"
)

// sampleEvents are the sample's events, recorded in order; each line then gets the id and time beside it.
var sampleEvents = []struct {
	caller *auth.Claims
	event  authz.Event
	id, at string
}{
	{
		caller: &auth.Claims{Subject: sampleUser, SubjectType: "user", Org: sampleOrg},
		event: authz.Event{Action: "sample:doc:export", Resource: &authz.EventResource{Type: "sample::Doc", ID: "d-1", AppID: sampleApp}, Details: map[string]any{
			"rows": 120, "ratio": 1.5, "delta": -3, "ok": true, "none": nil, "list": []any{"b", "a", 2},
			"query": map[string]any{"text": "<a href=\"x\">&amp;</a>", "unicode": "é \u2028 \u2029 😀", "control": "tab\tnew\nline\x01"},
			"10":    "ten", "9": "nine",
		}},
		id: "019a8a3e-6c00-7000-8000-000000000001", at: "2026-11-14T10:00:00.123456789Z",
	},
	{
		event: authz.Event{Org: sampleOrg, Action: "sample:sync:run"},
		id:    "019a8a3e-6c00-7000-8000-000000000002", at: "2026-11-14T10:00:01Z",
	},
	{
		caller: &auth.Claims{Subject: sampleSA, SubjectType: "service_account", Org: sampleOrg},
		event:  authz.Event{Action: "sample:folder:share", Resource: &authz.EventResource{Type: "sample::Folder", ID: "f-1"}, Details: map[string]any{"with": map[string]any{"teams": []any{map[string]any{"z": 1, "a": 0}}}}},
		id:     "019a8a3e-6c00-7000-8000-000000000003", at: "2026-11-14T10:00:02.5Z",
	},
	{
		event: authz.Event{Org: sampleOrg, App: sampleApp, Action: "sample:sync:run", Details: map[string]any{"rows": 0}},
		id:    "019a8a3e-6c00-7000-8000-000000000004", at: "2026-11-14T10:00:03.000001Z",
	},
}

const (
	sampleDecisionID = "019a8a3e-6c00-7000-8000-000000000005"
	sampleDecisionAt = "2026-11-14T10:00:04.25Z"
)

// writeEventsSample records the sample events and one decision through the spool, as a backend would, against a
// console of its own that doesn't take records, then writes the spooled lines with the fixed ids and times.
func writeEventsSample(path string) {
	bundle := authz.Bundle{
		Format: 1, Org: sampleOrg, Version: "1.1", Apps: []string{sampleApp},
		AppModules:    map[string][]string{sampleApp: {"sample"}},
		ResourceTypes: map[string]string{"sample::Doc": "app", "sample::Folder": "org-or-app"},
		Events: []authz.BundleEvent{
			{ID: "sample:doc:export", ResourceTypes: []string{"sample::Doc"}},
			{ID: "sample:folder:share", ResourceTypes: []string{"sample::Folder"}},
			{ID: "sample:sync:run", ResourceTypes: []string{}},
		},
	}
	console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/authz/bundles/"+sampleOrg) {
			w.Header().Set("ETag", `"sample"`)
			_ = json.NewEncoder(w).Encode(bundle)
			return
		}
		w.WriteHeader(http.StatusServiceUnavailable) // records stay in the spool
	}))
	defer console.Close()
	dir, err := os.MkdirTemp("", "core-platform-events-sample-")
	if err != nil {
		fail(err)
	}
	defer os.RemoveAll(dir)
	ctx := context.Background()
	a, err := authz.NewAuthorizer(ctx, authz.Options{BaseURL: console.URL, Credential: "acb_e2e", SpoolDir: dir, Logger: log.New(io.Discard, "", 0)})
	if err != nil {
		fail(err)
	}
	fixed := map[string][2]string{}
	for _, sample := range sampleEvents {
		id, err := a.RecordEvent(ctx, sample.caller, sample.event)
		if err != nil {
			fail(err)
		}
		fixed[id] = [2]string{sample.id, sample.at}
	}
	reader := &auth.Claims{Subject: sampleUser, SubjectType: "user", Org: sampleOrg}
	if _, err := a.Authorize(ctx, reader, "sample:doc:read", authz.Resource{Type: "sample::Doc", ID: "d-1", AppID: sampleApp}); err != nil {
		fail(err)
	}
	files, _ := filepath.Glob(filepath.Join(dir, "core-platform-authz-*.spool"))
	if len(files) != 1 {
		fail(fmt.Errorf("expected one spool file, got %v", files))
	}
	raw, err := os.ReadFile(files[0])
	if err != nil {
		fail(err)
	}
	_ = a.Close(ctx) // the console doesn't take records, so this fails; the lines are already read
	var out bytes.Buffer
	lines := bytes.Split(bytes.TrimRight(raw, "\n"), []byte("\n"))
	for _, line := range lines {
		var head struct{ ID, At string }
		if err := json.Unmarshal(line, &head); err != nil {
			fail(err)
		}
		values, isEvent := fixed[head.ID]
		if !isEvent {
			values = [2]string{sampleDecisionID, sampleDecisionAt}
		}
		line = bytes.Replace(line, []byte(`"id":"`+head.ID+`"`), []byte(`"id":"`+values[0]+`"`), 1)
		line = bytes.Replace(line, []byte(`"at":"`+head.At+`"`), []byte(`"at":"`+values[1]+`"`), 1)
		out.Write(line)
		out.WriteByte('\n')
	}
	if len(lines) != len(sampleEvents)+1 {
		fail(fmt.Errorf("expected %d lines, got %d", len(sampleEvents)+1, len(lines)))
	}
	if err := os.WriteFile(path, out.Bytes(), 0o644); err != nil {
		fail(err)
	}
	emit(map[string]any{"phase": "written", "path": path, "lines": len(lines)})
}
