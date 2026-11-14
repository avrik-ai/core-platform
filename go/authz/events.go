package authz

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/avrik-ai/core-platform/go/auth"
)

// Module events (feature 011, specs/011-module-audit-api/contracts/backend-api.md). The checks and the details rules
// are ports of src/server/authz/events.ts (eventProblem) and src/server/audit/event-rules.ts, made in the same order
// with the same reasons; the shared fixtures in testdata/events.json hold them to that.

// Event is a module event a backend records in the org's audit log.
type Event struct {
	// Org is required without a caller; with one it defaults to, and must equal, the caller's org.
	Org string
	// App is optional. With a resource whose AppID is set, the two must be equal; without a resource, it's the App
	// the event happened in.
	App string
	// Action is a declared event, such as "insights:query:run". Its module is the part before the first ":".
	Action   string
	Resource *EventResource
	// Details is optional: a JSON object of at most 16,384 bytes and 5 levels, with no secret-like field names and no
	// credential-like values.
	Details map[string]any
}

// EventResource is what an event is about. AppID is "" only for "org-or-app" resource types.
type EventResource struct{ Type, ID, AppID string }

// EventError is a refused event. Reason is one of the reasons shared with TypeScript and Python.
type EventError struct{ Reason string }

func (e *EventError) Error() string { return "authz: event refused: " + e.Reason }

// EventSink is implemented by the default spool sink, and by custom sinks that accept module events. RecordEvent must
// make the line durable before returning; line is one JSON object without a trailing newline.
type EventSink interface {
	RecordEvent(ctx context.Context, line []byte) error
}

// RecordEvent checks the event against the org's bundle and returns its id, a UUIDv7, once it's durably in the spool.
// caller is the verified caller, or nil when the backend acts on its own. Refusals are *EventError; the bundle is
// fetched, and must be fresh, as for Authorize (fail closed).
func (a *Authorizer) RecordEvent(ctx context.Context, caller *auth.Claims, event Event) (string, error) {
	sink, ok := a.sink.(EventSink)
	if !ok {
		return "", &EventError{Reason: "the audit sink doesn't accept events"}
	}
	org, reason := eventOrg(caller, event.Org)
	if reason != "" {
		return "", &EventError{Reason: reason}
	}
	if org == "" {
		return "", &EventError{Reason: "the org isn't available"}
	}
	s, err := a.snapshotFor(ctx, org)
	if err != nil {
		return "", &EventError{Reason: "the org isn't available"}
	}
	in := eventInput{org: event.Org, caller: caller, app: event.App, action: event.Action, resource: event.Resource}
	if event.Details != nil {
		in.details, in.hasDetails = normalizeDetails(event.Details), true
	}
	checked, reason := s.checkEvent(in)
	if reason != "" {
		return "", &EventError{Reason: reason}
	}
	id, err := newRecordID()
	if err != nil {
		return "", err
	}
	line, err := eventLine(id, a.now(), caller, event, checked)
	if err != nil {
		return "", err
	}
	if err := sink.RecordEvent(ctx, line); err != nil {
		var full *spoolFullError
		if errors.As(err, &full) {
			return "", &EventError{Reason: full.reason}
		}
		return "", fmt.Errorf("authz: the event couldn't be recorded: %w", err)
	}
	return id, nil
}

// eventInput is what the checks take. details is a generic JSON value (from encoding/json), so values that aren't
// objects can be checked too; hasDetails is false when they were omitted.
type eventInput struct {
	org        string
	caller     *auth.Claims
	app        string
	action     string
	resource   *EventResource
	details    any
	hasDetails bool
}

// checkedEvent is an event as it will be recorded.
type checkedEvent struct {
	module  string
	org     string
	app     string // "" for an org-level event
	details map[string]any
	// canonical is the details' canonical text, whose UTF-8 length the size limit counts.
	canonical string
}

// eventOrg is the event's org, or the first reason the caller rules refuse it.
func eventOrg(caller *auth.Claims, org string) (string, string) {
	if caller == nil {
		if org == "" {
			return "", "an org is required without a caller"
		}
		return org, ""
	}
	if org != "" && org != caller.Org {
		return "", "the caller is in another org"
	}
	return caller.Org, ""
}

// checkEvent is eventProblem (src/server/authz/events.ts) for a backend: no request App and no bound module. It
// returns the first reason the event can't be recorded, in the contract's order, or the event as it will be recorded.
func (s *snapshot) checkEvent(in eventInput) (checkedEvent, string) {
	org, reason := eventOrg(in.caller, in.org)
	if reason != "" {
		return checkedEvent{}, reason
	}
	event, declared := s.events[in.action]
	if !declared {
		return checkedEvent{}, in.action + " isn't a declared event"
	}
	r := in.resource
	if r == nil && len(event.resourceTypes) > 0 {
		return checkedEvent{}, in.action + " needs a resource"
	}
	if r != nil && !event.resourceTypes[r.Type] {
		return checkedEvent{}, r.Type + " isn't a resource type of " + in.action
	}
	if r != nil && r.AppID == "" && s.bundle.ResourceTypes[r.Type] != "org-or-app" {
		return checkedEvent{}, r.Type + " needs an App"
	}
	app := in.app
	if r != nil {
		app = r.AppID
		if in.app != "" && in.app != app {
			return checkedEvent{}, "the resource is in another App"
		}
	}
	if app != "" && (!s.apps[app] || s.disabled["apps"][app]) {
		return checkedEvent{}, "the App isn't in the org"
	}
	if in.caller != nil && in.caller.App != "" && app != in.caller.App {
		return checkedEvent{}, "the credential is limited to another App"
	}
	// Org-level events have no App to turn a module on in. Paid-module gates aren't consulted (FR-011).
	if app != "" && !s.appModules[app][event.module] {
		return checkedEvent{}, "the module is off in the App"
	}
	details, canonical, problem := checkDetails(in.details, in.hasDetails)
	if problem != "" {
		return checkedEvent{}, problem
	}
	return checkedEvent{module: event.module, org: org, app: app, details: details, canonical: canonical}, ""
}

// The details rules (src/server/audit/event-rules.ts, research R5).
const (
	maxDetailsBytes = 16_384
	maxDetailsDepth = 5
	maxFieldName    = 100
)

// notJSON stands for details that encoding/json can't write, such as a NaN or a channel.
type notJSON struct{}

// normalizeDetails is the details as the generic JSON value they encode to, or notJSON. Details made of generic values
// are copied directly; anything else goes through encoding/json.
func normalizeDetails(details map[string]any) any {
	if value, ok := plainValue(details); ok {
		return value
	}
	raw, err := json.Marshal(details)
	if err != nil {
		return notJSON{}
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return notJSON{}
	}
	return value
}

// plainValue copies a value made only of what encoding/json decodes to, and Go's integers, as json.Unmarshal of its
// json.Marshal would; false for anything else, such as structs, float32s or strings that aren't valid UTF-8, which
// encoding/json changes.
func plainValue(value any) (any, bool) {
	switch v := value.(type) {
	case nil, bool:
		return v, true
	case string:
		return v, utf8.ValidString(v)
	case float64:
		return v, !math.IsNaN(v) && !math.IsInf(v, 0)
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	case int32:
		return float64(v), true
	case []any:
		items := make([]any, len(v))
		for i, item := range v {
			copied, ok := plainValue(item)
			if !ok {
				return nil, false
			}
			items[i] = copied
		}
		return items, true
	case map[string]any:
		out := make(map[string]any, len(v))
		for name, item := range v {
			copied, ok := plainValue(item)
			if !ok || !utf8.ValidString(name) {
				return nil, false
			}
			out[name] = copied
		}
		return out, true
	}
	return nil, false
}

// checkDetails checks a module event's details, given as a generic JSON value. Omitted details are {}. It returns a
// copy with -0 written as 0, as JavaScript writes it, and the canonical text.
func checkDetails(details any, given bool) (map[string]any, string, string) {
	if !given {
		return map[string]any{}, "{}", ""
	}
	object, isObject := details.(map[string]any)
	if !isObject {
		if _, broken := details.(notJSON); !broken {
			return nil, "", "details must be an object"
		}
	}
	sorted, ok := canonicalValue(details)
	if !ok {
		return nil, "", "details must hold only JSON values"
	}
	object = sorted.(map[string]any)
	text := canonicalJSON(object)
	if len(text) > maxDetailsBytes {
		return nil, "", fmt.Sprintf("details are larger than %d bytes", maxDetailsBytes)
	}
	if depthOf(object) > maxDetailsDepth {
		return nil, "", fmt.Sprintf("details are nested more than %d levels", maxDetailsDepth)
	}
	if problem := walkDetails(object, "details"); problem != "" {
		return nil, "", problem
	}
	return object, text, ""
}

// canonicalValue is a copy of a generic JSON value, or false when something in it isn't one.
func canonicalValue(value any) (any, bool) {
	switch v := value.(type) {
	case nil, bool, string:
		return v, true
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return nil, false
		}
		if v == 0 {
			return float64(0), true // -0 is written as 0
		}
		return v, true
	case []any:
		items := make([]any, len(v))
		for i, item := range v {
			copied, ok := canonicalValue(item)
			if !ok {
				return nil, false
			}
			items[i] = copied
		}
		return items, true
	case map[string]any:
		out := make(map[string]any, len(v))
		for name, item := range v {
			copied, ok := canonicalValue(item)
			if !ok {
				return nil, false
			}
			out[name] = copied
		}
		return out, true
	}
	return nil, false
}

func sortedNames(object map[string]any) []string {
	names := make([]string, 0, len(object))
	for name := range object {
		names = append(names, name)
	}
	sort.Strings(names) // byte order of UTF-8 is code-point order, as event-rules.ts sorts
	return names
}

// canonicalJSON is event-rules.ts's canonicalJson: compact JSON with object keys in code-point order at every level,
// strings escaped as JSON.stringify escapes them, and numbers written as JavaScript writes them. encoding/json differs:
// it escapes <, >, & and U+2028/U+2029, so it isn't used here.
func canonicalJSON(value any) string {
	var b strings.Builder
	writeCanonical(&b, value)
	return b.String()
}

func writeCanonical(b *strings.Builder, value any) {
	switch v := value.(type) {
	case nil:
		b.WriteString("null")
	case bool:
		b.WriteString(strconv.FormatBool(v))
	case string:
		writeJSString(b, v)
	case float64:
		b.WriteString(jsNumber(v))
	case []any:
		b.WriteByte('[')
		for i, item := range v {
			if i > 0 {
				b.WriteByte(',')
			}
			writeCanonical(b, item)
		}
		b.WriteByte(']')
	case map[string]any:
		b.WriteByte('{')
		for i, name := range sortedNames(v) {
			if i > 0 {
				b.WriteByte(',')
			}
			writeJSString(b, name)
			b.WriteByte(':')
			writeCanonical(b, v[name])
		}
		b.WriteByte('}')
	}
}

// writeJSString writes a string as JSON.stringify does: ", \, \b \f \n \r \t escaped, other characters below U+0020
// as \u00xx, and everything else as UTF-8. Go strings decoded from JSON hold no lone surrogates, which JSON.stringify
// would escape.
func writeJSString(b *strings.Builder, text string) {
	const hex = "0123456789abcdef"
	b.WriteByte('"')
	for i := 0; i < len(text); i++ {
		c := text[i]
		switch c {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if c < 0x20 {
				b.WriteString(`\u00`)
				b.WriteByte(hex[c>>4])
				b.WriteByte(hex[c&0xf])
			} else {
				b.WriteByte(c)
			}
		}
	}
	b.WriteByte('"')
}

// jsNumber writes a finite number as JavaScript's Number.prototype.toString does (ECMA-262 Number::toString): the
// shortest digits that round-trip, in plain notation from 1e-6 up to 1e21 and in exponent notation, such as 1e+21 or
// 1.5e-7, outside it. Integral values below 1e21 have no fraction. This is the rule encoding/json follows for float64.
func jsNumber(value float64) string {
	if value == 0 {
		return "0"
	}
	abs := math.Abs(value)
	format := byte('f')
	if abs < 1e-6 || abs >= 1e21 {
		format = 'e'
	}
	out := strconv.AppendFloat(nil, value, format, -1, 64)
	if format == 'e' {
		// Go writes e-07 and e+07; JavaScript writes e-7 and e+7.
		n := len(out)
		if n >= 4 && out[n-4] == 'e' && out[n-2] == '0' {
			out[n-2] = out[n-1]
			out = out[:n-1]
		}
	}
	return string(out)
}

// depthOf counts objects and arrays: the top-level object is level 1.
func depthOf(value any) int {
	deepest := 0
	switch v := value.(type) {
	case []any:
		for _, item := range v {
			deepest = max(deepest, depthOf(item))
		}
		return 1 + deepest
	case map[string]any:
		for _, item := range v {
			deepest = max(deepest, depthOf(item))
		}
		return 1 + deepest
	}
	return 0
}

// walkDetails walks keys in code-point order and arrays in order, and returns the first problem with its path.
func walkDetails(value any, path string) string {
	switch v := value.(type) {
	case string:
		if looksLikeCredential(v) {
			return path + ": the value looks like a credential"
		}
	case []any:
		for i, item := range v {
			if problem := walkDetails(item, path+"["+strconv.Itoa(i)+"]"); problem != "" {
				return problem
			}
		}
	case map[string]any:
		for _, name := range sortedNames(v) {
			inner := path + "." + name
			if length := utf8.RuneCountInString(name); length < 1 || length > maxFieldName {
				return fmt.Sprintf("%s: names must be 1 to %d characters", inner, maxFieldName)
			}
			if sensitiveName(name) {
				return inner + ": the name looks like a secret"
			}
			if problem := walkDetails(v[name], inner); problem != "" {
				return problem
			}
		}
	}
	return ""
}

var (
	sensitiveAnywhere = set([]string{"secret", "secrets", "password", "passwords", "passwd", "hash", "credential"})
	sensitiveLast     = set([]string{"key", "keys", "token", "tokens", "credentials"})
)

func isLowerOrDigit(r rune) bool { return r >= 'a' && r <= 'z' || r >= '0' && r <= '9' }

// nameWords splits a field name as event-rules.ts does: a space between [a-z0-9] and a following [A-Z], lowercased
// (as JavaScript's toLowerCase), then split on [^a-z0-9]+ with empty words dropped.
func nameWords(name string) []string {
	var words []string
	var word []byte
	end := func() {
		if len(word) > 0 {
			words = append(words, string(word))
			word = word[:0]
		}
	}
	previous := rune(-1)
	for _, r := range name {
		if r >= 'A' && r <= 'Z' && isLowerOrDigit(previous) {
			end()
		}
		previous = r
		lower := unicode.ToLower(r)
		switch {
		case r == '\u0130':
			// JavaScript lowercases İ to "i" and a combining dot, which ends the word.
			word = append(word, 'i')
			end()
		case isLowerOrDigit(lower):
			word = append(word, byte(lower))
		default:
			end()
		}
	}
	end()
	return words
}

// sensitiveName is whether a field's name says it holds key material: secret, apiKey, token_hash, emailKey...
// keyId and tokenId are allowed.
func sensitiveName(name string) bool {
	words := nameWords(name)
	if len(words) == 0 {
		return false
	}
	for _, word := range words {
		if sensitiveAnywhere[word] {
			return true
		}
	}
	return sensitiveLast[words[len(words)-1]]
}

var (
	// platformCredential is an API key, service account key, SCIM token or backend credential
	// (src/server/auth/credentials.ts).
	platformCredential = regexp.MustCompile(`(^|[^A-Za-z0-9_])(acp|acb|scim)_[a-z0-9]{8}_[A-Za-z0-9]{32}($|[^A-Za-z0-9])`)
	privateKey         = regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----`)
	// tokenShape is three base64url segments; a signed token's first decodes to a JSON object with "alg".
	tokenShape = regexp.MustCompile(`(^|[^A-Za-z0-9_.-])([A-Za-z0-9_-]{4,})\.([A-Za-z0-9_-]{4,})\.([A-Za-z0-9_-]*)`)
)

func isTokenHeader(segment string) bool {
	if len(segment)%4 == 1 {
		return false
	}
	raw, err := base64.RawURLEncoding.DecodeString(segment)
	if err != nil {
		return false
	}
	var header any
	if json.Unmarshal(raw, &header) != nil {
		return false
	}
	object, ok := header.(map[string]any)
	if !ok {
		return false
	}
	_, isString := object["alg"].(string)
	return isString
}

// looksLikeCredential is whether a string holds a platform credential, a signed token or a private key block. Like
// JavaScript's matchAll, the token shapes are found left to right without overlapping.
func looksLikeCredential(value string) bool {
	// Each pattern needs these, so most strings skip the regular expressions.
	if (strings.Contains(value, "acp_") || strings.Contains(value, "acb_") || strings.Contains(value, "scim_")) && platformCredential.MatchString(value) {
		return true
	}
	if strings.Contains(value, "-----BEGIN ") && privateKey.MatchString(value) {
		return true
	}
	if strings.Count(value, ".") < 2 {
		return false
	}
	for _, match := range tokenShape.FindAllStringSubmatchIndex(value, -1) {
		if isTokenHeader(value[match[4]:match[5]]) {
			return true
		}
	}
	return false
}

// wireEvent is a module event's spool line, in the contract's field order (research R8).
type wireEvent struct {
	Kind      string         `json:"kind"`
	ID        string         `json:"id"`
	Org       string         `json:"org"`
	App       string         `json:"app,omitempty"`
	At        string         `json:"at"`
	Principal *wirePrin      `json:"principal,omitempty"`
	Action    string         `json:"action"`
	Resource  *wireResource  `json:"resource,omitempty"`
	Details   map[string]any `json:"details"`
}

// eventLine is the event's spool line, written with encoding/json as decision lines are (map keys sorted, HTML
// escaped). Without a caller there's no principal: the backend acted on its own.
func eventLine(id string, at time.Time, caller *auth.Claims, event Event, checked checkedEvent) ([]byte, error) {
	out := wireEvent{
		Kind:    kindEvent,
		ID:      id,
		Org:     checked.org,
		App:     checked.app,
		At:      at.UTC().Format(time.RFC3339Nano),
		Action:  event.Action,
		Details: checked.details,
	}
	if caller != nil {
		out.Principal = &wirePrin{Type: caller.SubjectType, ID: caller.Subject}
	}
	if event.Resource != nil {
		out.Resource = &wireResource{Type: event.Resource.Type, ID: event.Resource.ID}
	}
	return json.Marshal(out)
}
