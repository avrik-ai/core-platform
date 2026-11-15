package authz

import (
	"context"
	"slices"
	"testing"
	"time"
)

func p95(durations []time.Duration) time.Duration {
	sorted := slices.Clone(durations)
	slices.Sort(sorted)
	return sorted[len(sorted)*95/100]
}

// Recording a module event costs no more than recording a decision (SC-003): both go through the same spool and group
// commit, so an event's p95 stays within a decision's, with the tolerance for fsync jitter that timing tests here
// allow. The two are measured alternately in one run, so neither gets a quieter disk.
func TestEventRecordingKeepsUpWithDecisions(t *testing.T) {
	if testing.Short() {
		t.Skip("timing test")
	}
	c := newConsole(t)
	c.fail.Store(true) // records stay in the spool, so sending doesn't compete with the measurement
	a := eventAuthorizer(t, c, t.TempDir(), func(o *Options) { o.SpoolMax = 1 << 30 })
	defer a.Close(context.Background())
	entry := a.entry(orgID)
	snap, _ := newSnapshot(&c.bundle)
	entry.snapshot, entry.fetched = snap, time.Now()
	event := exportEvent
	event.Details = map[string]any{"rows": 120, "query": map[string]any{"source": "ds1", "filters": []any{"region = 'eu'", "year > 2020"}}}
	ctx := context.Background()
	decide := func() time.Duration {
		started := time.Now()
		if _, err := a.Authorize(ctx, caller, "demo:project:read", project); err != nil {
			t.Fatal(err)
		}
		return time.Since(started)
	}
	record := func() time.Duration {
		started := time.Now()
		if _, err := a.RecordEvent(ctx, caller, event); err != nil {
			t.Fatal(err)
		}
		return time.Since(started)
	}
	for range 20 { // warm up
		decide()
		record()
	}
	const runs = 300
	decisions := make([]time.Duration, 0, runs)
	events := make([]time.Duration, 0, runs)
	for i := range runs {
		if i%2 == 0 {
			decisions = append(decisions, decide())
			events = append(events, record())
		} else {
			events = append(events, record())
			decisions = append(decisions, decide())
		}
	}
	decisionP95, eventP95 := p95(decisions), p95(events)
	t.Logf("p95: decision %s, event %s", decisionP95, eventP95)
	if eventP95 > decisionP95*3/2 {
		t.Fatalf("an event's p95 (%s) is more than 1.5 times a decision's (%s)", eventP95, decisionP95)
	}
}
