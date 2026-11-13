// Command e2e drives an Authorizer against a real console for tests/db/authz/go-backend.test.ts (004 task T060). It
// measures check latency, waits for "changed" on stdin, then reports how long the change took to apply.
//
// With -adopt <dir>, it instead delivers the spool files other processes left in dir, as a Go backend sharing a
// spool folder with Python ones would, to a console of its own that only counts records, and prints their ids
// (python/tests/test_go_interop.py, feature 010 task T038).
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
	flag.Parse()
	if *adopt != "" {
		adoptLeftovers(*adopt)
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
	var ids []string
	console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Records []struct {
				ID string `json:"id"`
			} `json:"records"`
		}
		if r.URL.Path != "/api/core-platform/v1/authz/decisions" || json.NewDecoder(r.Body).Decode(&body) != nil {
			http.Error(w, `{"error":"invalid","problems":[]}`, http.StatusUnprocessableEntity)
			return
		}
		mu.Lock()
		for _, record := range body.Records {
			ids = append(ids, record.ID)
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
	emit(map[string]any{"phase": "adopted", "ids": ids})
}
