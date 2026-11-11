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
	// BaseURL is the console's base URL.
	BaseURL string
	// Credential is a backend credential, "acb_…", created with `core-platform authz backend-key create`.
	Credential string
	// HTTPClient is optional.
	HTTPClient *http.Client
	// Refresh is how often bundles are revalidated: default 30s, at most 60s.
	Refresh time.Duration
	// MaxStale is how long after its last successful refresh a bundle is still used when refreshes fail: default and
	// maximum 60s. After that, checks deny (FR-034, constitution Principle III).
	MaxStale time.Duration
	// SpoolDir is where decision records are spooled; default os.TempDir(). Use persistent storage on Lambda. It may be
	// shared by several processes: each writes its own locked file. The 10 ms latency target assumes local SSD;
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
	AppID      string // "" only for "org-or-app" types and platform::Org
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
	done    chan struct{}
	now     func() time.Time
}

// NewAuthorizer starts an authorizer. It refuses a Refresh or MaxStale over 60 seconds.
func NewAuthorizer(ctx context.Context, opts Options) (*Authorizer, error) {
	if opts.BaseURL == "" || !strings.HasPrefix(opts.Credential, "acb_") {
		return nil, errors.New("authz: BaseURL and a backend credential (acb_…) are required")
	}
	if opts.Refresh == 0 {
		opts.Refresh = 30 * time.Second
	}
	if opts.MaxStale == 0 {
		opts.MaxStale = 60 * time.Second
	}
	if opts.Refresh > time.Minute || opts.MaxStale > time.Minute {
		return nil, errors.New("authz: Refresh and MaxStale can be at most 60 seconds, so changes apply within a minute (FR-034)")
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
		sink, err := newSpoolSink(opts.SpoolDir, opts.SpoolMax, 2*time.Second, postDecisions(a.client, opts.BaseURL, opts.Credential), a.logger)
		if err != nil {
			return nil, err
		}
		a.sink = sink
	}
	go a.refreshLoop()
	_ = ctx
	return a, nil
}

func (a *Authorizer) fetch(ctx context.Context, orgID string, entry *orgEntry) error {
	url := strings.TrimRight(a.options.BaseURL, "/") + "/api/core-platform/v1/authz/bundles/" + orgID
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+a.options.Credential)
	// A bundle whose licensing terms change by time (feature 009) is fetched whole once that time passes: the
	// version, and so the ETag, doesn't change then.
	stale := entry.snapshot != nil && !entry.snapshot.licensingRefreshAt.IsZero() && !a.now().Before(entry.snapshot.licensingRefreshAt)
	if entry.etag != "" && !stale {
		request.Header.Set("If-None-Match", entry.etag)
	}
	response, err := a.client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusNotModified:
		entry.fetched = a.now()
		return nil
	case http.StatusOK:
		var bundle Bundle
		if err := json.NewDecoder(io.LimitReader(response.Body, 64<<20)).Decode(&bundle); err != nil {
			return err
		}
		snap, err := newSnapshot(&bundle)
		if err != nil {
			return err
		}
		entry.snapshot = snap
		entry.etag = response.Header.Get("ETag")
		entry.fetched = a.now()
		return nil
	case http.StatusNotFound:
		entry.snapshot = nil
		entry.etag = ""
		entry.fetched = a.now()
		return nil
	default:
		return fmt.Errorf("authz: bundle for org %s: %s", orgID, response.Status)
	}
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

// snapshotFor returns a fresh-enough bundle for the org, fetching it on first use (R15).
func (a *Authorizer) snapshotFor(ctx context.Context, orgID string) (*snapshot, error) {
	entry := a.entry(orgID)
	entry.mu.Lock()
	defer entry.mu.Unlock()
	if entry.fetched.IsZero() || a.now().Sub(entry.fetched) > a.options.Refresh {
		if err := a.fetch(ctx, orgID, entry); err != nil {
			a.logger.Printf("authz: refreshing org %s failed: %v", orgID, err)
		}
	}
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
		for id, entry := range orgs {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			entry.mu.Lock()
			if err := a.fetch(ctx, id, entry); err != nil {
				a.logger.Printf("authz: refreshing org %s failed: %v", id, err)
			}
			entry.mu.Unlock()
			cancel()
		}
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

func resourceIn(s *snapshot, r Resource) Resource {
	if r.Type == "platform::Org" {
		r.ID = s.bundle.Org
	}
	if r.Type == "platform::App" && r.AppID == "" {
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
	result := s.decide(a.input(caller, action, r))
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
		id, err := newRecordID()
		if err != nil {
			return make([]bool, len(rs)), fmt.Errorf("%w: %v", ErrDenied, err)
		}
		record := DecisionRecord{ID: id, OrgID: caller.Org, At: a.now(), PrincipalType: caller.SubjectType, PrincipalID: caller.Subject, Action: action, Allowed: true}
		seen := map[string]bool{}
		chunk := make([]bool, end-start)
		for i, r := range rs[start:end] {
			r = resourceIn(s, r)
			if record.Resource.Type == "" {
				record.Resource = Resource{Type: r.Type}
			}
			result := s.decide(a.input(caller, action, r))
			ok := result.Decision == "allow"
			chunk[i] = ok
			record.Allowed = record.Allowed && ok
			record.Items = append(record.Items, DecisionItem{Resource: Resource{Type: r.Type, ID: r.ID}, Allowed: ok, Policies: result.Policies, Error: result.errorText()})
			for _, policy := range result.Policies {
				if !seen[policy] {
					seen[policy] = true
					record.Policies = append(record.Policies, policy)
				}
			}
		}
		if err := a.sink.Record(ctx, record); err != nil {
			return make([]bool, len(rs)), fmt.Errorf("%w: the decisions couldn't be recorded: %v", ErrDenied, err)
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
// module's own license.Verify. It fetches the bundle as Authorize does.
func (a *Authorizer) LicenseKeys(ctx context.Context, orgID string) ([]string, error) {
	s, err := a.snapshotFor(ctx, orgID)
	if err != nil {
		return nil, err
	}
	return append([]string(nil), s.bundle.LicenseKeys...), nil
}

// Close sends spooled decision records and stops refreshing.
func (a *Authorizer) Close(ctx context.Context) error {
	select {
	case <-a.stop:
	default:
		close(a.stop)
	}
	<-a.done
	return a.sink.Close(ctx)
}
