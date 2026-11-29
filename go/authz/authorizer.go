package authz

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/avrik-ai/core-platform/go/auth"
)

// Options configure an Authorizer (specs/004-authorization/contracts/screens-cli-go.md).
type Options struct {
	// Source is where bundles come from and records go: NewDatabaseSource reads the console's database, so the
	// backend needs no path to the console (docs/authz.md, "Backends and the database").
	Source Source
	// BaseURL is the console's base URL, for the HTTP path that predates Source. Ignored when Source is set.
	BaseURL string
	// Credential is a backend credential, "acb_…", for the HTTP path. Ignored when Source is set.
	Credential string
	// HTTPClient is optional.
	HTTPClient *http.Client
	// Refresh is how often bundles are revalidated: default 30s, at most 60s.
	Refresh time.Duration
	// MaxStale is how long after its last successful refresh a bundle is still used when refreshes fail: default and
	// maximum 60s. After that, checks deny. That holds over HTTP, where a refresh is a request to the console. With a
	// Source that reads the database, a refresh succeeds while the last manifest it read hasn't expired, so the bound
	// there is the manifest's lifetime (five minutes by default, trust.publishExpirySeconds on the console), and a
	// process that has just started accepts a manifest up to that old.
	MaxStale time.Duration
	// SpoolDir is where decision records are spooled; default os.TempDir(). Use a folder only this backend's user can
	// write, on persistent storage. It may be shared by several processes: each writes its own locked file. The 10 ms latency target assumes local SSD;
	// network filesystems such as EFS add fsync time.
	SpoolDir string
	// SpoolMax is this process's spool limit in bytes; default 100 MB. Checks deny when it's full.
	SpoolMax int64
	// Audit replaces the spool with another durable sink.
	Audit AuditSink
	// Logger defaults to the standard logger.
	Logger *log.Logger
}

// Resource is what a check is about. Type is "<module>::<Type>", such as "compliance::Policy", or "platform::App" and
// "platform::Org".
type Resource struct {
	Type       string
	ID         string
	AppID      string // "" only for "org-or-app" types; ignored for platform::Org and platform::App
	Attributes map[string]string
	Tags       map[string]string
	CreatedBy  string // a user id, optional
}

// Reason names what decided: a role's permission set rule, a guardrail, or a system policy.
type Reason struct {
	Kind          string // "rule", "guardrail" or "system"
	Role          string
	PermissionSet string
	Rule          string
}

// Decision is a check's result.
type Decision struct {
	Allowed  bool
	Policies []string // determining policy ids
	Reasons  []Reason
}

// ErrDenied wraps every reason a check failed closed: no bundle, a stale bundle, an unwritable spool or an error.
var ErrDenied = errors.New("authz: denied")

type orgEntry struct {
	mu       sync.Mutex
	snapshot *snapshot
	etag     string
	fetched  time.Time // last successful fetch or revalidation
	used     time.Time
	inflight chan struct{} // closed when the running fetch ends; nil when none is running
}

// fetched is a bundle request's answer, applied to the org's entry under its lock.
type fetched struct {
	status   int // 200, 304 or 404
	snapshot *snapshot
	etag     string
}

func (entry *orgEntry) apply(result fetched, at time.Time) {
	switch result.status {
	case http.StatusOK:
		entry.snapshot, entry.etag = result.snapshot, result.etag
	case http.StatusNotFound:
		entry.snapshot, entry.etag = nil, ""
	}
	entry.fetched = at
}

// Authorizer decides requests with the console's policies, without calling the console per request (FR-034).
type Authorizer struct {
	options Options
	client  *http.Client
	sink    AuditSink
	logger  *log.Logger
	mu      sync.Mutex
	orgs    map[string]*orgEntry
	stop    chan struct{}
	stopped sync.Once
	done    chan struct{}
	now     func() time.Time
}

// refreshWorkers bounds how many orgs the background loop refreshes at once.
const refreshWorkers = 8

// NewAuthorizer starts an authorizer. It refuses a Refresh or MaxStale over 60 seconds.
func NewAuthorizer(ctx context.Context, opts Options) (*Authorizer, error) {
	if opts.Source == nil && (opts.BaseURL == "" || !strings.HasPrefix(opts.Credential, "acb_")) {
		return nil, errors.New("authz: a Source (NewDatabaseSource) is required")
	}
	if opts.Refresh == 0 {
		opts.Refresh = 30 * time.Second
	}
	if opts.MaxStale == 0 {
		opts.MaxStale = 60 * time.Second
	}
	if opts.Refresh > time.Minute || opts.MaxStale > time.Minute {
		return nil, errors.New("authz: Refresh and MaxStale can be at most 60 seconds, so changes apply within a minute")
	}
	a := &Authorizer{
		options: opts,
		client:  opts.HTTPClient,
		logger:  opts.Logger,
		orgs:    map[string]*orgEntry{},
		stop:    make(chan struct{}),
		done:    make(chan struct{}),
		now:     time.Now,
	}
	if a.client == nil {
		a.client = &http.Client{Timeout: 15 * time.Second}
	}
	if a.logger == nil {
		a.logger = log.Default()
	}
	a.sink = opts.Audit
	if a.sink == nil {
		send := postRecords(a.client, opts.BaseURL, opts.Credential)
		if opts.Source != nil {
			send = opts.Source.deliver
		}
		sink, err := newSpoolSink(opts.SpoolDir, opts.SpoolMax, 2*time.Second, send, a.logger)
		if err != nil {
			return nil, err
		}
		a.sink = sink
	}
	go a.refreshLoop()
	_ = ctx
	return a, nil
}

// fetch asks the console for the org's bundle. It takes the entry's state rather than the entry, so no lock is held
// while it waits on the network.
func (a *Authorizer) fetch(ctx context.Context, orgID, etag string, current *snapshot, now time.Time) (fetched, error) {
	if a.options.Source != nil {
		return a.options.Source.fetchBundle(ctx, orgID, etag)
	}
	url := strings.TrimRight(a.options.BaseURL, "/") + "/api/core-platform/v1/authz/bundles/" + orgID
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return fetched{}, err
	}
	request.Header.Set("Authorization", "Bearer "+a.options.Credential)
	// A bundle whose licensing terms change by time (feature 009) is fetched whole once that time passes: the
	// version, and so the ETag, doesn't change then.
	stale := current != nil && !current.licensingRefreshAt.IsZero() && !now.Before(current.licensingRefreshAt)
	if etag != "" && !stale {
		request.Header.Set("If-None-Match", etag)
	}
	response, err := a.client.Do(request)
	if err != nil {
		return fetched{}, err
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusNotModified, http.StatusNotFound:
		return fetched{status: response.StatusCode}, nil
	case http.StatusOK:
		var bundle Bundle
		if err := json.NewDecoder(io.LimitReader(response.Body, 64<<20)).Decode(&bundle); err != nil {
			return fetched{}, err
		}
		snap, err := newSnapshot(&bundle)
		if err != nil {
			return fetched{}, err
		}
		return fetched{status: http.StatusOK, snapshot: snap, etag: response.Header.Get("ETag")}, nil
	default:
		return fetched{}, fmt.Errorf("authz: bundle for org %s: %s", orgID, response.Status)
	}
}

// refresh starts fetching the org's bundle unless a fetch is already running, and returns a channel that's closed
// when it ends. Callers hold entry.mu; the fetch runs without it, so checks never queue behind the network.
func (a *Authorizer) refresh(orgID string, entry *orgEntry) <-chan struct{} {
	if entry.inflight != nil {
		return entry.inflight
	}
	done := make(chan struct{})
	entry.inflight = done
	etag, current, clock := entry.etag, entry.snapshot, a.now
	go func() {
		defer close(done)
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		go func() {
			// Close ends fetches in flight.
			select {
			case <-a.stop:
				cancel()
			case <-ctx.Done():
			}
		}()
		result, err := a.fetch(ctx, orgID, etag, current, clock())
		entry.mu.Lock()
		defer entry.mu.Unlock()
		entry.inflight = nil
		if err != nil {
			a.logger.Printf("authz: refreshing org %s failed: %v", orgID, err)
			return
		}
		entry.apply(result, clock())
	}()
	return done
}

func (a *Authorizer) entry(orgID string) *orgEntry {
	a.mu.Lock()
	defer a.mu.Unlock()
	entry, ok := a.orgs[orgID]
	if !ok {
		entry = &orgEntry{}
		a.orgs[orgID] = entry
	}
	entry.used = a.now()
	return entry
}

// snapshotFor returns a fresh-enough bundle for the org (R15). A bundle that's due for a refresh but within MaxStale
// is used while it refreshes in the background. With none, or one too old, the check waits for a fetch, one shared by
// every check for the org, until ctx ends.
func (a *Authorizer) snapshotFor(ctx context.Context, orgID string) (*snapshot, error) {
	entry := a.entry(orgID)
	entry.mu.Lock()
	unusable := func() bool { return entry.fetched.IsZero() || a.now().Sub(entry.fetched) > a.options.MaxStale }
	// A fetch this check joined may have started before the bundle was too old; then it waits for one more, at most.
	for attempts := 0; attempts < 2 && unusable(); attempts++ {
		wait := a.refresh(orgID, entry)
		entry.mu.Unlock()
		select {
		case <-wait:
		case <-ctx.Done():
			return nil, fmt.Errorf("%w: org %s's bundle couldn't be loaded in time: %v", ErrDenied, orgID, ctx.Err())
		}
		entry.mu.Lock()
	}
	if !unusable() && a.now().Sub(entry.fetched) > a.options.Refresh {
		a.refresh(orgID, entry)
	}
	defer entry.mu.Unlock()
	if entry.fetched.IsZero() {
		return nil, fmt.Errorf("%w: no bundle for org %s yet", ErrDenied, orgID)
	}
	if a.now().Sub(entry.fetched) > a.options.MaxStale {
		return nil, fmt.Errorf("%w: org %s's bundle is more than %s old", ErrDenied, orgID, a.options.MaxStale)
	}
	if entry.snapshot == nil {
		return nil, fmt.Errorf("%w: org %s doesn't exist", ErrDenied, orgID)
	}
	return entry.snapshot, nil
}

func (a *Authorizer) refreshLoop() {
	defer close(a.done)
	ticker := time.NewTicker(a.options.Refresh)
	defer ticker.Stop()
	for {
		select {
		case <-a.stop:
			return
		case <-ticker.C:
		}
		a.mu.Lock()
		orgs := make(map[string]*orgEntry, len(a.orgs))
		for id, entry := range a.orgs {
			// Orgs nobody asked about for an hour are dropped and fetched again on next use.
			if a.now().Sub(entry.used) > time.Hour {
				delete(a.orgs, id)
				continue
			}
			orgs[id] = entry
		}
		a.mu.Unlock()
		// A few at a time, so many orgs don't flood the console, and a slow one doesn't hold up the rest.
		slots := make(chan struct{}, refreshWorkers)
		var wg sync.WaitGroup
		for id, entry := range orgs {
			select {
			case slots <- struct{}{}:
			case <-a.stop:
				wg.Wait()
				return
			}
			entry.mu.Lock()
			wait := a.refresh(id, entry)
			entry.mu.Unlock()
			wg.Go(func() {
				defer func() { <-slots }()
				select {
				case <-wait:
				case <-a.stop:
				}
			})
		}
		wg.Wait()
	}
}

func (a *Authorizer) input(caller *auth.Claims, action string, r Resource) loadInput {
	return loadInput{
		Principal:     principal{Type: caller.SubjectType, ID: caller.Subject},
		CredentialApp: caller.App,
		Action:        action,
		Now:           a.now(),
		Resource: located{
			CedarType:  r.Type,
			ID:         r.ID,
			AppID:      r.AppID,
			Attributes: r.Attributes,
			Tags:       r.Tags,
			CreatedBy:  r.CreatedBy,
		},
	}
}

// decide refuses what the console would refuse before deciding (inputProblem), then decides.
func (a *Authorizer) decide(s *snapshot, caller *auth.Claims, action string, r Resource) outcome {
	if problem := s.inputProblem(action, r); problem != "" {
		return outcome{Decision: "not-found", Reason: problem}
	}
	return s.decide(a.input(caller, action, r))
}

func reasons(s *snapshot, policies []string, holdings []holding) []Reason {
	out := make([]Reason, 0, len(policies))
	for _, id := range policies {
		label := s.bundle.Labels.Policies[id]
		reason := Reason{Kind: label.Kind, PermissionSet: label.PermissionSet, Rule: label.Rule}
		if label.Kind == "rule" {
			for _, h := range holdings {
				for _, set := range s.bundle.Roles[h.Role] {
					if set == label.PermissionSetID && reason.Role == "" {
						reason.Role = s.bundle.Labels.Roles[h.Role]
					}
				}
			}
		}
		out = append(out, reason)
	}
	return out
}

// resourceIn places the org and Apps as the console does, whatever the caller passed: the org is in no App, and an App
// is in itself. Keeping a caller's AppID on the org would let roles assigned in that App decide an org-level action.
func resourceIn(s *snapshot, r Resource) Resource {
	if r.Type == "platform::Org" {
		r.ID = s.bundle.Org
		r.AppID = ""
	}
	if r.Type == "platform::App" {
		r.AppID = r.ID
	}
	return r
}

// Authorize decides for the verified caller (feature 003's auth.Claims). Errors, a missing or stale bundle, or a
// decision record that can't be written are a deny with a non-nil error (FR-010, FR-032a, FR-034).
func (a *Authorizer) Authorize(ctx context.Context, caller *auth.Claims, action string, r Resource) (Decision, error) {
	if caller == nil || caller.Org == "" {
		return Decision{}, fmt.Errorf("%w: no verified caller", ErrDenied)
	}
	s, err := a.snapshotFor(ctx, caller.Org)
	if err != nil {
		return Decision{}, err
	}
	r = resourceIn(s, r)
	result := a.decide(s, caller, action, r)
	decision := Decision{Allowed: result.Decision == "allow", Policies: result.Policies, Reasons: reasons(s, result.Policies, result.holdings)}
	id, err := newRecordID()
	if err != nil {
		return Decision{}, fmt.Errorf("%w: %v", ErrDenied, err)
	}
	record := DecisionRecord{
		ID:            id,
		OrgID:         caller.Org,
		AppID:         r.AppID,
		At:            a.now(),
		PrincipalType: caller.SubjectType,
		PrincipalID:   caller.Subject,
		Action:        action,
		Resource:      r,
		Allowed:       decision.Allowed,
		Policies:      result.Policies,
		Error:         result.errorText(),
	}
	if err := a.sink.Record(ctx, record); err != nil {
		return Decision{}, fmt.Errorf("%w: the decision couldn't be recorded: %v", ErrDenied, err)
	}
	if len(result.Errors) > 0 {
		return decision, fmt.Errorf("%w: %s", ErrDenied, strings.Join(result.Errors, "; "))
	}
	return decision, nil
}

// Filter checks each resource and writes one decision record for the batch (FR-032). Batches over 200 resources are
// split into records of 200.
func (a *Authorizer) Filter(ctx context.Context, caller *auth.Claims, action string, rs []Resource) ([]bool, error) {
	allowed := make([]bool, len(rs))
	if caller == nil || caller.Org == "" {
		return allowed, fmt.Errorf("%w: no verified caller", ErrDenied)
	}
	s, err := a.snapshotFor(ctx, caller.Org)
	if err != nil {
		return allowed, err
	}
	for start := 0; start < len(rs); start += 200 {
		end := min(start+200, len(rs))
		// A batch record holds one resource type (contracts/http.md), so mixed types get one record each.
		var records []*DecisionRecord
		byType := map[string]*DecisionRecord{}
		seen := map[*DecisionRecord]map[string]bool{}
		chunk := make([]bool, end-start)
		for i, r := range rs[start:end] {
			r = resourceIn(s, r)
			record := byType[r.Type]
			if record == nil {
				record = &DecisionRecord{OrgID: caller.Org, At: a.now(), PrincipalType: caller.SubjectType, PrincipalID: caller.Subject, Action: action, Resource: Resource{Type: r.Type}, Allowed: true}
				byType[r.Type] = record
				seen[record] = map[string]bool{}
				records = append(records, record)
			}
			result := a.decide(s, caller, action, r)
			ok := result.Decision == "allow"
			chunk[i] = ok
			record.Allowed = record.Allowed && ok
			record.Items = append(record.Items, DecisionItem{Resource: Resource{Type: r.Type, ID: r.ID}, Allowed: ok, Policies: result.Policies, Error: result.errorText()})
			for _, policy := range result.Policies {
				if !seen[record][policy] {
					seen[record][policy] = true
					record.Policies = append(record.Policies, policy)
				}
			}
		}
		for _, record := range records {
			id, err := newRecordID()
			if err != nil {
				return make([]bool, len(rs)), fmt.Errorf("%w: %v", ErrDenied, err)
			}
			record.ID = id
			if err := a.sink.Record(ctx, *record); err != nil {
				return make([]bool, len(rs)), fmt.Errorf("%w: the decisions couldn't be recorded: %v", ErrDenied, err)
			}
		}
		copy(allowed[start:end], chunk)
	}
	return allowed, nil
}

// NotFound writes the 404 a denied request must get, the same as for a resource that doesn't exist (constitution
// Principle II), in the platform's error shape.
func NotFound(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNotFound)
	_, _ = w.Write([]byte(`{"error":"not_found","message":"Not found."}`))
}

// LicenseKeys returns the license keys covering the org, from its bundle's licenseKeys (feature 009), for a paid
// module's own licensing.Verify. It fetches the bundle as Authorize does.
func (a *Authorizer) LicenseKeys(ctx context.Context, orgID string) ([]string, error) {
	s, err := a.snapshotFor(ctx, orgID)
	if err != nil {
		return nil, err
	}
	return append([]string(nil), s.bundle.LicenseKeys...), nil
}

// Close sends spooled decision records and stops refreshing.
func (a *Authorizer) Close(ctx context.Context) error {
	a.stopped.Do(func() { close(a.stop) })
	<-a.done
	return a.sink.Close(ctx)
}
