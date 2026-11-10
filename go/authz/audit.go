package authz

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// DecisionRecord is one decision, or one batch from Filter, as POST /authz/decisions takes it
// (specs/004-authorization/contracts/http.md, "Decision records").
type DecisionRecord struct {
	// ID is a UUIDv7 created when the record is spooled; the console stores each id once, so resends are harmless.
	ID            string
	OrgID         string
	AppID         string // "" when none
	At            time.Time
	PrincipalType string // "user" or "service_account"
	PrincipalID   string
	Action        string
	Resource      Resource // type and id are sent; attributes and tags aren't. For a batch, only the type
	Allowed       bool     // for a batch: true only when every item was allowed
	Policies      []string // for a batch: every item's policies, once each
	Error         string   // set when an error caused the deny
	Items         []DecisionItem
}

// DecisionItem is one resource's decision within a batch.
type DecisionItem struct {
	Resource Resource
	Allowed  bool
	Policies []string
	Error    string
}

// AuditSink receives decision records. Record must make the record durable before returning and must not wait on
// the network: an error denies the decision (FR-032a).
type AuditSink interface {
	Record(ctx context.Context, r DecisionRecord) error
	Close(ctx context.Context) error
}

type wireResource struct {
	Type string `json:"type"`
	ID   string `json:"id,omitempty"`
}

type wireItem struct {
	Resource wireResource `json:"resource"`
	Decision string       `json:"decision"`
	Policies []string     `json:"policies"`
	Error    *string      `json:"error,omitempty"`
}

type wireRecord struct {
	ID        string       `json:"id"`
	Org       string       `json:"org"`
	App       *string      `json:"app"`
	At        string       `json:"at"`
	Principal wirePrin     `json:"principal"`
	Action    string       `json:"action"`
	Resource  wireResource `json:"resource"`
	Decision  string       `json:"decision"`
	Policies  []string     `json:"policies"`
	Error     *string      `json:"error,omitempty"`
	Items     []wireItem   `json:"items,omitempty"`
}

type wirePrin struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

func decisionWord(allowed bool) string {
	if allowed {
		return "allow"
	}
	return "deny"
}

func optional(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func (r DecisionRecord) wire() wireRecord {
	policies := r.Policies
	if policies == nil {
		policies = []string{}
	}
	out := wireRecord{
		ID:        r.ID,
		Org:       r.OrgID,
		App:       optional(r.AppID),
		At:        r.At.UTC().Format(time.RFC3339Nano),
		Principal: wirePrin{Type: r.PrincipalType, ID: r.PrincipalID},
		Action:    r.Action,
		Resource:  wireResource{Type: r.Resource.Type},
		Decision:  decisionWord(r.Allowed),
		Policies:  policies,
		Error:     optional(r.Error),
	}
	if len(r.Items) == 0 {
		out.Resource.ID = r.Resource.ID
		return out
	}
	for _, item := range r.Items {
		itemPolicies := item.Policies
		if itemPolicies == nil {
			itemPolicies = []string{}
		}
		out.Items = append(out.Items, wireItem{
			Resource: wireResource{Type: item.Resource.Type, ID: item.Resource.ID},
			Decision: decisionWord(item.Allowed),
			Policies: itemPolicies,
			Error:    optional(item.Error),
		})
	}
	return out
}

// newRecordID is a UUIDv7, so records sort by time and the console can check its age.
func newRecordID() (string, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return "", err
	}
	return id.String(), nil
}

// spoolSink writes each record to this process's spool file, fsynced with group commit before Record returns, and
// sends the spool to the console in the background (research R15).
type spoolSink struct {
	dir     string
	max     int64
	send    func(ctx context.Context, lines [][]byte) error
	every   time.Duration
	logger  *log.Logger
	file    *os.File
	path    string
	mu      sync.Mutex // guards file writes, size and sent
	size    int64
	sent    int64
	queue   chan *pending
	stop    chan struct{}
	stopped chan struct{}
	syncs   int // fsync calls, for tests
	closed  bool
	failed  error
}

type pending struct {
	line []byte
	done chan error
}

const spoolPrefix = "core-platform-authz-"

func newSpoolSink(dir string, max int64, every time.Duration, send func(context.Context, [][]byte) error, logger *log.Logger) (*spoolSink, error) {
	if dir == "" {
		dir = os.TempDir()
	}
	if max <= 0 {
		max = 100 << 20
	}
	host, _ := os.Hostname()
	random := make([]byte, 6)
	if _, err := rand.Read(random); err != nil {
		return nil, err
	}
	s := &spoolSink{
		dir:     dir,
		max:     max,
		send:    send,
		every:   every,
		logger:  logger,
		path:    filepath.Join(dir, fmt.Sprintf("%s%s-%d-%s.spool", spoolPrefix, strings.NewReplacer("/", "_", " ", "_").Replace(host), os.Getpid(), hex.EncodeToString(random))),
		queue:   make(chan *pending, 1024),
		stop:    make(chan struct{}),
		stopped: make(chan struct{}),
	}
	file, err := os.OpenFile(s.path, os.O_CREATE|os.O_RDWR|os.O_APPEND, 0o600)
	if err != nil {
		// The spool can't be written: every decision will deny until it can (FR-032a).
		s.failed = fmt.Errorf("authz: the decision spool %s can't be written: %w", dir, err)
		close(s.stopped)
		return s, nil
	}
	if err := lockFile(file, true); err != nil {
		_ = file.Close()
		return nil, fmt.Errorf("authz: can't lock the spool file: %w", err)
	}
	s.file = file
	if temporaryFilesystem(dir) {
		logger.Printf("authz: the decision spool %s is on a temporary filesystem; records there are lost with the machine. Use persistent storage (docs/authz.md).", dir)
	}
	go s.commitLoop()
	go s.sendLoop()
	return s, nil
}

// Record appends the record and returns once it's fsynced, sharing one fsync with records that arrive meanwhile.
func (s *spoolSink) Record(ctx context.Context, r DecisionRecord) error {
	if s.failed != nil {
		return s.failed
	}
	line, err := json.Marshal(r.wire())
	if err != nil {
		return err
	}
	p := &pending{line: append(line, '\n'), done: make(chan error, 1)}
	s.mu.Lock()
	closed := s.closed
	s.mu.Unlock()
	if closed {
		return errors.New("authz: the decision spool is closed")
	}
	select {
	case s.queue <- p:
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case err := <-p.done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// commitLoop is the group commit: it takes every record waiting, writes them, fsyncs once, and answers them all.
func (s *spoolSink) commitLoop() {
	for {
		var batch []*pending
		select {
		case first := <-s.queue:
			batch = append(batch, first)
		case <-s.stop:
			return
		}
	drain:
		for {
			select {
			case next := <-s.queue:
				batch = append(batch, next)
			default:
				break drain
			}
		}
		s.mu.Lock()
		var err error
		for _, p := range batch {
			if s.size+int64(len(p.line)) > s.max {
				p.done <- errors.New("authz: the decision spool is full because the console can't be reached")
				continue
			}
			if _, werr := s.file.Write(p.line); werr != nil {
				err = werr
				break
			}
			s.size += int64(len(p.line))
		}
		if err == nil {
			err = s.file.Sync()
			s.syncs++
		}
		s.mu.Unlock()
		for _, p := range batch {
			select {
			case p.done <- err:
			default:
			}
		}
	}
}

// readLines returns the records in a spool file after offset.
func readLines(file *os.File, offset int64) ([][]byte, int64, error) {
	if _, err := file.Seek(offset, io.SeekStart); err != nil {
		return nil, offset, err
	}
	var lines [][]byte
	reader := bufio.NewReader(file)
	end := offset
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 && line[len(line)-1] == '\n' {
			lines = append(lines, bytes.TrimRight(line, "\n"))
			end += int64(len(line))
		}
		if err != nil {
			break
		}
	}
	return lines, end, nil
}

// flush sends what's in this process's spool, 500 records at a time, and empties the file once all are accepted.
func (s *spoolSink) flush(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file == nil || s.sent >= s.size {
		return nil
	}
	lines, end, err := readLines(s.file, s.sent)
	if err != nil {
		return err
	}
	for start := 0; start < len(lines); start += 500 {
		stop := min(start+500, len(lines))
		if err := s.send(ctx, lines[start:stop]); err != nil {
			return err
		}
	}
	s.sent = end
	if s.sent == s.size {
		if err := s.file.Truncate(0); err != nil {
			return err
		}
		s.size, s.sent = 0, 0
	}
	return nil
}

// adopt sends and deletes spool files that other, exited processes left behind.
func (s *spoolSink) adopt(ctx context.Context) {
	matches, _ := filepath.Glob(filepath.Join(s.dir, spoolPrefix+"*.spool"))
	for _, path := range matches {
		if path == s.path {
			continue
		}
		file, err := os.OpenFile(path, os.O_RDWR, 0o600)
		if err != nil {
			continue
		}
		if lockFile(file, false) != nil {
			_ = file.Close() // its process is still running
			continue
		}
		lines, _, err := readLines(file, 0)
		sentAll := err == nil
		for start := 0; sentAll && start < len(lines); start += 500 {
			if s.send(ctx, lines[start:min(start+500, len(lines))]) != nil {
				sentAll = false
			}
		}
		if sentAll {
			_ = os.Remove(path)
		}
		_ = unlockFile(file)
		_ = file.Close()
	}
}

func (s *spoolSink) sendLoop() {
	defer close(s.stopped)
	ticker := time.NewTicker(s.every)
	defer ticker.Stop()
	for {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		s.adopt(ctx)
		if err := s.flush(ctx); err != nil {
			s.logger.Printf("authz: decision records couldn't be sent yet: %v", err)
		}
		cancel()
		select {
		case <-ticker.C:
		case <-s.stop:
			return
		}
	}
}

// Close sends what's spooled and stops.
func (s *spoolSink) Close(ctx context.Context) error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	s.mu.Unlock()
	if s.file == nil {
		return s.failed
	}
	close(s.stop)
	<-s.stopped
	err := s.flush(ctx)
	s.mu.Lock()
	empty := s.size == 0
	s.mu.Unlock()
	_ = unlockFile(s.file)
	_ = s.file.Close()
	if err == nil && empty {
		_ = os.Remove(s.path)
	}
	return err
}

// postDecisions sends records to the console.
func postDecisions(client *http.Client, baseURL, credential string) func(context.Context, [][]byte) error {
	return func(ctx context.Context, lines [][]byte) error {
		body := bytes.NewBufferString(`{"records":[`)
		for i, line := range lines {
			if i > 0 {
				body.WriteByte(',')
			}
			body.Write(line)
		}
		body.WriteString("]}")
		request, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(baseURL, "/")+"/api/core-platform/v1/authz/decisions", body)
		if err != nil {
			return err
		}
		request.Header.Set("Authorization", "Bearer "+credential)
		request.Header.Set("Content-Type", "application/json")
		response, err := client.Do(request)
		if err != nil {
			return err
		}
		defer response.Body.Close()
		if response.StatusCode != http.StatusAccepted {
			detail, _ := io.ReadAll(io.LimitReader(response.Body, 2048))
			return fmt.Errorf("authz: the console refused decision records: %s %s", response.Status, detail)
		}
		return nil
	}
}
