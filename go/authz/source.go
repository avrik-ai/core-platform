package authz

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/avrik-ai/core-platform/go/trust"
)

// Source is where an Authorizer reads bundles and sends what it records. DatabaseSource reads the console's
// database; nothing calls the console.
type Source interface {
	fetchBundle(ctx context.Context, orgID, have string) (fetched, error)
	deliver(ctx context.Context, kind string, lines [][]byte) error
}

// DatabaseOptions configure a DatabaseSource.
type DatabaseOptions struct {
	// Poll is how often the manifest is read: default 15 seconds.
	Poll time.Duration
	// Logger defaults to the standard logger.
	Logger *log.Logger
}

// store is the database access a DatabaseSource needs; sqlStore is the real one.
type store interface {
	manifest(ctx context.Context) (trust.ManifestRow, error)
	bundle(ctx context.Context, orgID string) (trust.BundleRow, error)
	keys(ctx context.Context) (trust.KeysRow, error)
	// insert adds a batch; a batch that's already there (the same backend, stream and number) returns errDuplicate.
	insert(ctx context.Context, batch trust.Batch) error
}

var errDuplicate = errors.New("authz: batch already delivered")
var errNoRow = errors.New("authz: nothing published yet")

// DatabaseSource reads the bundles the console publishes in its database, checked against the pinned root public
// keys, and reports through the audit inbox, each batch signed with the backend's key (docs/authz.md, "Backends and
// the database"). Its database role needs SELECT on published_manifest, published_bundles and published_keys and
// INSERT on audit_inbox, nothing else (docs/database.md, section 4).
type DatabaseSource struct {
	store   store
	secrets *trust.Secrets
	poll    time.Duration
	logger  *log.Logger
	now     func() time.Time

	mu       sync.Mutex
	manifest *trust.Manifest
	readAt   time.Time

	sendMu   sync.Mutex
	stream   string
	batch    int64
	previous string
	pending  *trust.Batch
}

// NewDatabaseSource reads a Postgres database through db, which may use any driver. secrets usually come from
// trust.EnvSecrets().
func NewDatabaseSource(db *sql.DB, secrets *trust.Secrets, opts DatabaseOptions) *DatabaseSource {
	return newDatabaseSource(sqlStore{db}, secrets, opts)
}

func newDatabaseSource(s store, secrets *trust.Secrets, opts DatabaseOptions) *DatabaseSource {
	if opts.Poll <= 0 {
		opts.Poll = 15 * time.Second
	}
	if opts.Logger == nil {
		opts.Logger = log.Default()
	}
	return &DatabaseSource{
		store:    s,
		secrets:  secrets,
		poll:     opts.Poll,
		logger:   opts.Logger,
		now:      time.Now,
		stream:   uuid.NewString(),
		previous: trust.FirstPrevious,
	}
}

func (s *DatabaseSource) log(event, reason string) {
	line, _ := json.Marshal(map[string]string{"event": event, "reason": reason})
	s.logger.Print(string(line))
}

// Manifest returns the latest acceptable manifest, reading it again once Poll has passed. With none acceptable, it
// keeps the last one until that expires, then fails, so checks deny.
func (s *DatabaseSource) Manifest(ctx context.Context) (*trust.Manifest, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if s.manifest != nil && now.Sub(s.readAt) < s.poll {
		return s.manifest, nil
	}
	row, err := s.store.manifest(ctx)
	var manifest *trust.Manifest
	if err == nil {
		manifest, err = trust.VerifyManifest(s.secrets.RootKeys, row, now, s.manifest)
		switch {
		case errors.Is(err, trust.ErrTampered):
			s.log("core-platform.tamper", err.Error())
		case errors.Is(err, trust.ErrStale):
			s.log("core-platform.stale", err.Error())
		}
	}
	if err == nil {
		s.manifest, s.readAt = manifest, now
		return manifest, nil
	}
	last := s.manifest
	if last != nil && now.UnixMilli() <= last.Expires+trust.ClockSkew.Milliseconds() {
		return last, nil
	}
	return nil, fmt.Errorf("%w: no current manifest: %v", ErrDenied, err)
}

func (s *DatabaseSource) fetchBundle(ctx context.Context, orgID, have string) (fetched, error) {
	manifest, err := s.Manifest(ctx)
	if err != nil {
		return fetched{}, err
	}
	entry, ok := manifest.Orgs[orgID]
	if !ok {
		return fetched{status: http.StatusNotFound}, nil
	}
	if entry.Locked {
		// The console found the org's records changed outside it: deny everything in it until an operator repairs it.
		s.log("core-platform.tamper", "org "+orgID+" is locked")
		return fetched{status: http.StatusNotFound}, nil
	}
	version := strconv.FormatInt(entry.Version, 10)
	if version == have {
		return fetched{status: http.StatusNotModified}, nil
	}
	row, err := s.store.bundle(ctx, orgID)
	if err != nil {
		return fetched{}, err
	}
	plain, err := trust.OpenBundle(s.secrets, row, entry.Version)
	if err != nil {
		if errors.Is(err, trust.ErrTampered) {
			s.log("core-platform.tamper", err.Error())
		}
		return fetched{}, err
	}
	var bundle Bundle
	if err := json.Unmarshal(plain, &bundle); err != nil {
		return fetched{}, err
	}
	snap, err := newSnapshot(&bundle)
	if err != nil {
		return fetched{}, err
	}
	return fetched{status: http.StatusOK, snapshot: snap, etag: version}, nil
}

// TokenKeys returns the console's token verification keys (a JWKS document), checked against the manifest, for
// auth.NewVerifier's KeySource.
func (s *DatabaseSource) TokenKeys(ctx context.Context) ([]byte, error) {
	manifest, err := s.Manifest(ctx)
	if err != nil {
		return nil, err
	}
	row, err := s.store.keys(ctx)
	if err != nil {
		return nil, err
	}
	if err := trust.VerifyKeys(s.secrets.RootKeys, row, manifest.Keys); err != nil {
		s.log("core-platform.tamper", err.Error())
		return nil, err
	}
	return []byte(row.JWKS), nil
}

// deliver inserts one signed batch. A batch that failed is sent again first, byte for byte, so the console sees an
// unbroken stream; one already there was delivered.
func (s *DatabaseSource) deliver(ctx context.Context, kind string, lines [][]byte) error {
	s.sendMu.Lock()
	defer s.sendMu.Unlock()
	if s.pending != nil {
		if err := s.send(ctx); err != nil {
			return err
		}
	}
	inbox := "decisions"
	if kind == kindEvent {
		inbox = "events"
	}
	var payload strings.Builder
	payload.WriteByte('[')
	for i, line := range lines {
		if i > 0 {
			payload.WriteByte(',')
		}
		payload.Write(line)
	}
	payload.WriteByte(']')
	batch := trust.SignBatch(s.secrets, s.stream, s.batch+1, inbox, s.previous, payload.String())
	s.pending = &batch
	return s.send(ctx)
}

func (s *DatabaseSource) send(ctx context.Context) error {
	err := s.store.insert(ctx, *s.pending)
	if err != nil && !errors.Is(err, errDuplicate) {
		return err
	}
	s.batch, s.previous, s.pending = s.pending.Batch, trust.Link(s.pending.Signature), nil
	return nil
}

type sqlStore struct{ db *sql.DB }

func (q sqlStore) manifest(ctx context.Context) (trust.ManifestRow, error) {
	var row trust.ManifestRow
	err := q.db.QueryRowContext(ctx,
		`select key_version, body, signature from core_platform.published_manifest where id`).
		Scan(&row.KeyVersion, &row.Body, &row.Signature)
	if errors.Is(err, sql.ErrNoRows) {
		err = errNoRow
	}
	return row, err
}

func (q sqlStore) bundle(ctx context.Context, orgID string) (trust.BundleRow, error) {
	var row trust.BundleRow
	err := q.db.QueryRowContext(ctx,
		`select org_id::text, version, key_version, nonce, payload, signature
		   from core_platform.published_bundles where org_id = $1::uuid`, orgID).
		Scan(&row.OrgID, &row.Version, &row.KeyVersion, &row.Nonce, &row.Payload, &row.Signature)
	if errors.Is(err, sql.ErrNoRows) {
		err = fmt.Errorf("%w: org %s's bundle is missing", trust.ErrTampered, orgID)
	}
	return row, err
}

func (q sqlStore) keys(ctx context.Context) (trust.KeysRow, error) {
	var row trust.KeysRow
	err := q.db.QueryRowContext(ctx,
		`select version, key_version, jwks, signature from core_platform.published_keys where id`).
		Scan(&row.Version, &row.KeyVersion, &row.JWKS, &row.Signature)
	if errors.Is(err, sql.ErrNoRows) {
		err = errNoRow
	}
	return row, err
}

func (q sqlStore) insert(ctx context.Context, b trust.Batch) error {
	_, err := q.db.ExecContext(ctx,
		`insert into core_platform.audit_inbox (backend_id, stream, batch, kind, payload, previous, signature)
		 values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7)`,
		b.BackendID, b.Stream, b.Batch, b.Kind, b.Payload, b.Previous, b.Signature)
	if err != nil && isUniqueViolation(err) {
		return errDuplicate
	}
	return err
}

// isUniqueViolation recognizes SQLSTATE 23505 from any Postgres driver.
func isUniqueViolation(err error) bool {
	var coded interface{ SQLState() string }
	if errors.As(err, &coded) {
		return coded.SQLState() == "23505"
	}
	return strings.Contains(err.Error(), "23505") || strings.Contains(err.Error(), "duplicate key")
}
