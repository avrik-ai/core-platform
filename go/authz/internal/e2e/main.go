// Command e2e drives an Authorizer against a real console for tests/db/authz/go-backend.test.ts (004 task T060). It
// measures check latency, waits for "changed" on stdin, then reports how long the change took to apply.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"sort"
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
	flag.Parse()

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
