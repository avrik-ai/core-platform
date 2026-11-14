// Command e2e drives an Authorizer against a real console for tests/db/authz/go-backend.test.ts (004 task T060). It
// measures check latency, waits for "changed" on stdin, then reports how long the change took to apply.
//
// With -adopt <dir>, it instead delivers the spool files other processes left in dir, as a Go backend sharing a
// spool folder with Python ones would, to a console of its own that only counts records, and prints their ids
// (python/tests/test_go_interop.py, feature 010 task T038). Decision ids are in "ids", module event ids in "eventIds".
//
// With -event, it records module events (feature 011 task T031): one from the flags, -count times, or, with -stdin,
// one per JSON line read from stdin. It prints each event's id or refusal, then sends the spool and stops.
//
// With -write-events-sample <file>, it writes a spool file of module event lines and a decision line, with fixed ids
// and times, for python/tests/data/go-events-sample.spool.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/avrik-ai/core-platform/go/auth"
	"github.com/avrik-ai/core-platform/go/authz"
)

func emit(value map[string]any) {
	line, _ := json.Marshal(value)
	fmt.Println(string(line))
}

func main() {
	base := flag.String("base", "", "the console's base URL")
	credential := flag.String("credential", "", "a backend credential")
	org := flag.String("org", "", "org id")
	user := flag.String("user", "", "user id")
	app := flag.String("app", "", "App id")
	action := flag.String("action", "demo:project:read", "action")
	refresh := flag.Duration("refresh", 30*time.Second, "bundle refresh interval")
	measure := flag.Int("measure", 200, "checks to time")
	spool := flag.String("spool", "", "spool directory")
	adopt := flag.String("adopt", "", "deliver the leftover spool files in this directory, then exit")
	event := flag.Bool("event", false, "record module events, then exit")
	sample := flag.String("write-events-sample", "", "write a sample spool file of module events to this path, then exit")
	var opts eventFlags
	flag.StringVar(&opts.token, "token", "", "with -event: the caller's access token, verified against -issuer; without it and -user, there's no caller")
	flag.StringVar(&opts.issuer, "issuer", "", "with -event: the token issuer; default -base")
	flag.StringVar(&opts.subjectType, "subject-type", "user", "with -event and -user: user or service_account")
	flag.StringVar(&opts.callerApp, "caller-app", "", "with -event and -user: the App the caller's credential is limited to")
	flag.StringVar(&opts.resourceType, "resource-type", "", "with -event: the resource's Cedar type; none without it")
	flag.StringVar(&opts.resourceID, "resource-id", "", "with -event: the resource's id")
	flag.StringVar(&opts.resourceApp, "resource-app", "", "with -event: the resource's App")
	flag.StringVar(&opts.details, "details", "", "with -event: the details, a JSON object")
	flag.IntVar(&opts.count, "count", 1, "with -event: how many times to record the event")
	flag.BoolVar(&opts.stdin, "stdin", false, "with -event: record one event per JSON line on stdin instead, until EOF")
	flag.Int64Var(&opts.spoolMax, "spool-max", 0, "with -event: the spool limit in bytes")
	flag.Parse()
	if *adopt != "" {
		adoptLeftovers(*adopt)
		return
	}
	if *sample != "" {
		writeEventsSample(*sample)
		return
	}
	if *event {
		opts.base, opts.credential, opts.spool, opts.refresh = *base, *credential, *spool, *refresh
		opts.org, opts.app, opts.user, opts.action = *org, *app, *user, *action
		recordEvents(opts)
		return
	}

	a, err := authz.NewAuthorizer(context.Background(), authz.Options{
		BaseURL: *base, Credential: *credential, Refresh: *refresh, SpoolDir: *spool, Logger: log.New(io.Discard, "", 0),
	})
	if err != nil {
		emit(map[string]any{"phase": "error", "error": err.Error()})
		os.Exit(1)
	}
	caller := &auth.Claims{Subject: *user, SubjectType: "user", Org: *org}
	resource := authz.Resource{Type: "demo::Project", ID: "p1", AppID: *app}
	check := func() (bool, time.Duration) {
		start := time.Now()
		decision, err := a.Authorize(context.Background(), caller, *action, resource)
		return err == nil && decision.Allowed, time.Since(start)
	}
	allowed, _ := check() // the first check fetches the bundle
	var durations []time.Duration
	for range *measure {
		_, took := check()
		durations = append(durations, took)
	}
	sort.Slice(durations, func(i, j int) bool { return durations[i] < durations[j] })
	p95 := durations[len(durations)*95/100]
	emit(map[string]any{"phase": "measured", "allowed": allowed, "p95ms": float64(p95.Microseconds()) / 1000})

	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() && scanner.Text() != "changed" {
	}
	start := time.Now()
	denied := false
	for time.Since(start) < 70*time.Second {
		if ok, _ := check(); !ok {
			denied = true
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	emit(map[string]any{"phase": "changed", "denied": denied, "seconds": time.Since(start).Seconds()})
	_ = a.Close(context.Background())
	emit(map[string]any{"phase": "closed"})
}

// adoptLeftovers delivers dir's leftover spool files to a local console that accepts every record, and prints their
// ids once no spool file is left.
func adoptLeftovers(dir string) {
	var mu sync.Mutex
	var ids, eventIDs []string
	console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Records []struct {
				ID string `json:"id"`
			} `json:"records"`
		}
		received := map[string]*[]string{"/api/core-platform/v1/authz/decisions": &ids, "/api/core-platform/v1/authz/events": &eventIDs}[r.URL.Path]
		if received == nil || json.NewDecoder(r.Body).Decode(&body) != nil {
			http.Error(w, `{"error":"invalid","problems":[]}`, http.StatusUnprocessableEntity)
			return
		}
		mu.Lock()
		for _, record := range body.Records {
			*received = append(*received, record.ID)
		}
		mu.Unlock()
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte(`{"accepted":0}`))
	}))
	defer console.Close()
	a, err := authz.NewAuthorizer(context.Background(), authz.Options{
		BaseURL: console.URL, Credential: "acb_e2e", SpoolDir: dir, Logger: log.New(io.Discard, "", 0),
	})
	if err != nil {
		emit(map[string]any{"phase": "error", "error": err.Error()})
		os.Exit(1)
	}
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		matches, _ := filepath.Glob(filepath.Join(dir, "core-platform-authz-*.spool"))
		if len(matches) <= 1 { // only this process's own file is left
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	_ = a.Close(context.Background())
	mu.Lock()
	defer mu.Unlock()
	if eventIDs == nil {
		eventIDs = []string{}
	}
	emit(map[string]any{"phase": "adopted", "ids": ids, "eventIds": eventIDs})
}
