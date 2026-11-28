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
	"regexp"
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

var (
	uuidPattern         = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	actionPattern       = regexp.MustCompile(`^[a-z][a-z0-9-]*:[a-z0-9:*-]+$`)
	resourceTypePattern = regexp.MustCompile(`^[a-z][a-z0-9_]*::[A-Z][A-Za-z0-9]*$`)
)

// maxErrorText is the longest error the console stores; longer ones are cut, not refused.
const maxErrorText = 2000

// problem says why the console would refuse the record (specs/004-authorization/contracts/http.md, "Decision
// records"), or "". A record it refuses can never be stored, so the decision denies rather than going unaudited.
func (r DecisionRecord) problem() string {
	idOK := func(id string) bool { return id != "" && len(id) <= 200 }
	switch {
	case !uuidPattern.MatchString(r.OrgID):
		return "the org id isn't a UUID"
	case r.AppID != "" && !uuidPattern.MatchString(r.AppID):
		return "the App id isn't a UUID"
	case r.PrincipalType != "user" && r.PrincipalType != "service_account":
		return "the principal must be a user or a service account"
	case !uuidPattern.MatchString(r.PrincipalID):
		return "the principal id isn't a UUID"
	case len(r.Action) > 200 || !actionPattern.MatchString(r.Action):
		return fmt.Sprintf("%q isn't an action id", r.Action)
	case !resourceTypePattern.MatchString(r.Resource.Type):
		return fmt.Sprintf("%q isn't a resource type", r.Resource.Type)
	case len(r.Items) == 0 && !idOK(r.Resource.ID):
		return "the resource id must be 1 to 200 characters"
	case len(r.Items) > 200:
		return "a batch has at most 200 items"
	}
	for _, item := range r.Items {
		if item.Resource.Type != r.Resource.Type {
			return "every item in a batch must have the batch's resource type"
		}
		if !idOK(item.Resource.ID) {
			return "each item's resource id must be 1 to 200 characters"
		}
	}
	return ""
}

func errorText(text string) *string {
	if len(text) > maxErrorText {
		text = text[:maxErrorText]
	}
	return optional(text)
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
		Error:     errorText(r.Error),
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
			Error:    errorText(item.Error),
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
	send    sender
	every   time.Duration
	logger  *log.Logger
	file    *os.File
	path    string
	mu      sync.Mutex // guards file writes, size, sent, aside and asideSeen
	flushMu sync.Mutex // one flush at a time: flush reads, sends and records progress without holding mu
	size    int64
	sent    int64
	// aside is the size of this process's file of records the console refused; it counts toward max, so checks still
	// deny when refusals persist (FR-032a). asideSeen holds those already there, so a resent chunk adds none twice.
	aside     int64
	asideSeen map[string]bool
	// refused holds leftover files already reported as not this user's; only the send loop touches it.
	refused map[string]bool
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

// sender posts lines of one kind to the console: decision lines to /authz/decisions, event lines to /authz/events.
type sender func(ctx context.Context, kind string, lines [][]byte) error

// The kinds of spooled lines, and the console route each is posted to.
const (
	kindDecision = "decision"
	kindEvent    = "module_event"
)

// spoolFullError is the spool at its limit. Its reason is the text shared with the Python SDK, which RecordEvent
// refuses with.
type spoolFullError struct{ reason string }

func (e *spoolFullError) Error() string { return "authz: " + e.reason }

// notAcceptedError is the console answering 404 for a kind of record: an older console without /authz/events.
type notAcceptedError struct{ kind string }

func (e *notAcceptedError) Error() string {
	return fmt.Sprintf("authz: the console doesn't accept %s records", e.kind)
}

const spoolPrefix = "core-platform-authz-"

func newSpoolSink(dir string, max int64, every time.Duration, send sender, logger *log.Logger) (*spoolSink, error) {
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
		dir:       dir,
		max:       max,
		send:      send,
		every:     every,
		logger:    logger,
		path:      filepath.Join(dir, fmt.Sprintf("%s%s-%d-%s.spool", spoolPrefix, strings.NewReplacer("/", "_", " ", "_").Replace(host), os.Getpid(), hex.EncodeToString(random))),
		queue:     make(chan *pending, 1024),
		stop:      make(chan struct{}),
		stopped:   make(chan struct{}),
		asideSeen: map[string]bool{},
		refused:   map[string]bool{},
	}
	if info, err := os.Stat(s.path + ".rejected"); err == nil {
		s.aside = info.Size()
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
	if problem := r.problem(); problem != "" {
		return fmt.Errorf("authz: the decision record isn't valid: %s", problem)
	}
	line, err := json.Marshal(r.wire())
	if err != nil {
		return err
	}
	return s.enqueue(ctx, line)
}

// RecordEvent appends a module event's line, as Record does a decision's: in the same file, under the same limit.
func (s *spoolSink) RecordEvent(ctx context.Context, line []byte) error {
	if s.failed != nil {
		return s.failed
	}
	return s.enqueue(ctx, line)
}

// enqueue hands a line to the group commit and waits until it's fsynced.
func (s *spoolSink) enqueue(ctx context.Context, line []byte) error {
	p := &pending{line: append(append(make([]byte, 0, len(line)+1), line...), '\n'), done: make(chan error, 1)}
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
			if s.size+s.aside+int64(len(p.line)) > s.max {
				reason := "the console can't be reached"
				if s.aside > s.size {
					reason = fmt.Sprintf("the console refused the records in %s.rejected; review them, then remove the file", s.path)
				}
				p.done <- &spoolFullError{reason: "the decision spool is full because " + reason}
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

// flush sends what's in this process's spool, 500 records at a time, and empties the file once all are accepted. It
// holds the lock only to read and to record progress, so writing records never waits on the network.
func (s *spoolSink) flush(ctx context.Context) error {
	s.flushMu.Lock()
	defer s.flushMu.Unlock()
	s.mu.Lock()
	if s.file == nil || s.sent >= s.size {
		s.mu.Unlock()
		return nil
	}
	offset := s.sent
	lines, _, err := readLines(s.file, offset)
	s.mu.Unlock()
	if err != nil {
		return err
	}
	for start := 0; start < len(lines); start += 500 {
		chunk := lines[start:min(start+500, len(lines))]
		if err := s.deliver(ctx, s.path, chunk); err != nil {
			return err
		}
		for _, line := range chunk {
			offset += int64(len(line)) + 1
		}
		s.mu.Lock()
		s.sent = offset
		s.mu.Unlock()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sent == s.size {
		if err := s.file.Truncate(0); err != nil {
			return err
		}
		s.size, s.sent = 0, 0
		s.asideSeen = map[string]bool{}
	}
	return nil
}

// refusedError is the console refusing records as invalid: resending them can never succeed.
type refusedError struct {
	status   string
	problems []refusal
}

type refusal struct {
	Index  int    `json:"index"`
	Reason string `json:"reason"`
}

func (e *refusedError) Error() string {
	return fmt.Sprintf("authz: the console refused records: %s %v", e.status, e.problems)
}

// deliver sends records, setting aside any the console refuses as invalid and sending the rest, so one bad record
// can't hold up every record after it until the spool fills and every check denies. Decision lines go to
// /authz/decisions and module event lines to /authz/events, each batch's refusals mapped back to its own lines.
// Records set aside are kept in "<spool file>.rejected" for an operator, never sent again, and count toward the
// spool's limit. A refusal that names no record, like any other failure, is retried; so is the whole chunk, whose
// records the console stores once each by id.
func (s *spoolSink) deliver(ctx context.Context, spoolPath string, lines [][]byte) error {
	// A line that isn't JSON, such as one cut short by a full disk, would refuse the whole request.
	var decisions, events [][]byte
	broken := map[int]string{}
	for i, line := range lines {
		if !json.Valid(line) {
			broken[i] = "the spooled line isn't JSON"
			continue
		}
		var head struct {
			Kind any `json:"kind"`
		}
		_ = json.Unmarshal(line, &head) // a line that isn't an object goes as a decision, which the console refuses
		if head.Kind == kindEvent {
			events = append(events, line)
		} else {
			decisions = append(decisions, line)
		}
	}
	if len(broken) > 0 {
		if err := s.setAside(spoolPath, lines, broken); err != nil {
			return err
		}
	}
	if err := s.deliverKind(ctx, spoolPath, kindDecision, decisions); err != nil {
		return err
	}
	return s.deliverKind(ctx, spoolPath, kindEvent, events)
}

// deliverKind sends lines of one kind, setting aside those the console refuses. A console that answers 404 for module
// events, one older than feature 011 or downgraded while events waited, has them set aside so they never block
// decisions.
func (s *spoolSink) deliverKind(ctx context.Context, spoolPath, kind string, lines [][]byte) error {
	for len(lines) > 0 {
		err := s.send(ctx, kind, lines)
		var missing *notAcceptedError
		if kind == kindEvent && errors.As(err, &missing) {
			all := make(map[int]string, len(lines))
			for i := range lines {
				all[i] = "the console doesn't accept module events"
			}
			return s.setAside(spoolPath, lines, all)
		}
		var refused *refusedError
		if !errors.As(err, &refused) {
			return err
		}
		bad := map[int]string{}
		for _, problem := range refused.problems {
			if problem.Index >= 0 && problem.Index < len(lines) {
				bad[problem.Index] = problem.Reason
			}
		}
		if len(bad) == 0 {
			return err
		}
		if err := s.setAside(spoolPath, lines, bad); err != nil {
			return err
		}
		var rest [][]byte
		for i, line := range lines {
			if _, ok := bad[i]; !ok {
				rest = append(rest, line)
			}
		}
		lines = rest
	}
	return nil
}

// setAside moves the lines at the given indexes to "<spool file>.rejected", once each, and logs why.
func (s *spoolSink) setAside(spoolPath string, lines [][]byte, reasons map[int]string) error {
	own := spoolPath == s.path
	var fresh [][]byte
	s.mu.Lock()
	for i := range lines {
		if _, ok := reasons[i]; !ok {
			continue
		}
		if own && s.asideSeen[string(lines[i])] {
			continue
		}
		fresh = append(fresh, lines[i])
	}
	s.mu.Unlock()
	if len(fresh) == 0 {
		return nil
	}
	written, err := appendLines(spoolPath+".rejected", fresh)
	if err != nil {
		return err
	}
	if own {
		s.mu.Lock()
		s.aside += written
		for _, line := range fresh {
			s.asideSeen[string(line)] = true
		}
		s.mu.Unlock()
	}
	s.logger.Printf("authz: %d records can't be sent and are kept in %s.rejected (first reason: %s)", len(fresh), spoolPath, firstReason(reasons))
	return nil
}

func firstReason(reasons map[int]string) string {
	first := -1
	for index := range reasons {
		if first == -1 || index < first {
			first = index
		}
	}
	return reasons[first]
}

// appendLines appends lines to a file, fsyncs it, and returns the bytes written.
func appendLines(path string, lines [][]byte) (int64, error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return 0, err
	}
	var written int64
	for _, line := range lines {
		n, err := file.Write(append(append([]byte(nil), line...), '\n'))
		written += int64(n)
		if err != nil {
			_ = file.Close()
			return written, err
		}
	}
	if err := file.Sync(); err != nil {
		_ = file.Close()
		return written, err
	}
	return written, file.Close()
}

// adopt sends and deletes spool files that other, exited processes left behind.
func (s *spoolSink) adopt(ctx context.Context) {
	matches, _ := filepath.Glob(filepath.Join(s.dir, spoolPrefix+"*.spool"))
	for _, path := range matches {
		if path == s.path {
			continue
		}
		file, err := os.OpenFile(path, os.O_RDWR|openNoFollow, 0o600)
		if err != nil {
			continue
		}
		if !ownSpoolFile(file) {
			// Not a file this user's process left: never delivered as this backend's records.
			if !s.refused[path] {
				s.refused[path] = true
				s.logger.Printf("authz: %s isn't a spool file of this user's, or others can write it, so it's left alone", path)
			}
			_ = file.Close()
			continue
		}
		if lockFile(file, false) != nil {
			_ = file.Close() // its process is still running
			continue
		}
		lines, _, err := readLines(file, 0)
		sentAll := err == nil
		for start := 0; sentAll && start < len(lines); start += 500 {
			if s.deliver(ctx, path, lines[start:min(start+500, len(lines))]) != nil {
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

// postRecords sends records of one kind to the console: decisions to /authz/decisions, module events to
// /authz/events. Both take {"records": [...]} with the backend credential and answer alike.
func postRecords(client *http.Client, baseURL, credential string) sender {
	return func(ctx context.Context, kind string, lines [][]byte) error {
		route := "/api/core-platform/v1/authz/decisions"
		if kind == kindEvent {
			route = "/api/core-platform/v1/authz/events"
		}
		body := bytes.NewBufferString(`{"records":[`)
		for i, line := range lines {
			if i > 0 {
				body.WriteByte(',')
			}
			body.Write(line)
		}
		body.WriteString("]}")
		request, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(baseURL, "/")+route, body)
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
		if response.StatusCode == http.StatusAccepted {
			return nil
		}
		detail, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
		if response.StatusCode == http.StatusNotFound && kind == kindEvent {
			return &notAcceptedError{kind: "module event"}
		}
		if response.StatusCode == http.StatusUnprocessableEntity || response.StatusCode == http.StatusBadRequest {
			var answer struct {
				Error    string    `json:"error"`
				Problems []refusal `json:"problems"`
			}
			if json.Unmarshal(detail, &answer) == nil && answer.Error == "invalid" {
				return &refusedError{status: response.Status, problems: answer.Problems}
			}
		}
		if len(detail) > 2048 {
			detail = detail[:2048]
		}
		return fmt.Errorf("authz: the console couldn't take %s records: %s %s", kind, response.Status, detail)
	}
}
