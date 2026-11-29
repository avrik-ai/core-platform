package licensing

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"math"
	"regexp"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/lestrrat-go/jwx/v3/jwa"
	"github.com/lestrrat-go/jwx/v3/jwk"
	"github.com/lestrrat-go/jwx/v3/jws"
)

// LicenseType is the required typ header.
const LicenseType = "avrik-license+jwt"

// ClockTolerance is how far in the future a key's start may be.
const ClockTolerance = 5 * time.Minute

var (
	forbiddenHeaders = []string{"crit", "jku", "jwk", "x5u", "x5c"}
	uuidPattern      = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	segmentPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
)

// Options says what to check a key for (specs/009-licensing-paid-modules/contracts/server.md).
type Options struct {
	Module         string
	OrgID          string    // optional: an org-scoped key must name it
	InstallationID string    // optional: an installation-scoped key must name it
	Now            time.Time // zero means time.Now()
	// Keys are the product's license public keys, the JWK set its console gets in createConsole. core-platform
	// carries none: without them, only TestKeys can sign a key that verifies.
	Keys     jwk.Set
	TestKeys jwk.Set // optional; never read from the environment
}

// Check is the result. When Licensed is false, Reason is one of malformed, unknown-signer, invalid-signature,
// wrong-scope, not-yet-valid, ended or module-not-covered.
type Check struct {
	Licensed    bool
	Reason      string
	Stage       string
	EndsAt      time.Time
	NextStageAt time.Time
	Seats, Apps *int
	Edition     string
	LicenseID   string
	Customer    string
}

type claims struct {
	jti, customer, edition string
	scopeOrg, scopeInst    string
	modules                map[string]limits
	nbf, exp               float64
	graceDays, readOnly    int
}

type limits struct{ seats, apps *int }

func refused(reason string) Check { return Check{Licensed: false, Reason: reason} }

func decodeSegment(segment string) ([]byte, bool) {
	data, err := base64.RawURLEncoding.DecodeString(segment)
	return data, err == nil
}

func jsLength(s string) int { return len(utf16.Encode([]rune(s))) }

func isObject(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) > 0 && trimmed[0] == '{'
}

func stringClaim(m map[string]json.RawMessage, name string, minLen, maxLen int) (string, bool) {
	raw, ok := m[name]
	if !ok {
		return "", false
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", false
	}
	n := jsLength(value)
	if n < minLen || (maxLen > 0 && n > maxLen) {
		return "", false
	}
	return value, true
}

func numberClaim(m map[string]json.RawMessage, name string) (float64, bool) {
	raw, ok := m[name]
	if !ok {
		return 0, false
	}
	var value float64
	if err := json.Unmarshal(raw, &value); err != nil || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return 0, false
	}
	return value, true
}

func intIn(raw json.RawMessage, low, high float64) (int, bool) {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return 0, false
	}
	var value float64
	if err := json.Unmarshal(raw, &value); err != nil || value != math.Trunc(value) || value < low || value > high {
		return 0, false
	}
	return int(value), true
}

func parseClaims(payload []byte) (*claims, bool) {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(payload, &m); err != nil || m == nil {
		return nil, false
	}
	c := &claims{graceDays: DefaultGraceDays, readOnly: DefaultReadOnlyDays}
	var ok bool
	if iss, good := stringClaim(m, "iss", 0, 0); !good || iss != "avrik" {
		return nil, false
	}
	if c.jti, ok = stringClaim(m, "jti", 1, 100); !ok {
		return nil, false
	}
	if _, ok = stringClaim(m, "sub", 1, 0); !ok {
		return nil, false
	}
	if c.customer, ok = stringClaim(m, "customer", 1, 200); !ok {
		return nil, false
	}
	if c.edition, ok = stringClaim(m, "edition", 0, 0); !ok || (c.edition != "pro" && c.edition != "enterprise") {
		return nil, false
	}
	// scope: exactly one of {"org": uuid} or {"installation": uuid}.
	rawScope, ok := m["scope"]
	if !ok || !isObject(rawScope) {
		return nil, false
	}
	var scope map[string]json.RawMessage
	if err := json.Unmarshal(rawScope, &scope); err != nil || len(scope) != 1 {
		return nil, false
	}
	for name, raw := range scope {
		var id string
		if err := json.Unmarshal(raw, &id); err != nil || !uuidPattern.MatchString(id) {
			return nil, false
		}
		switch name {
		case "org":
			c.scopeOrg = id
		case "installation":
			c.scopeInst = id
		default:
			return nil, false
		}
	}
	// modules: at least one, each {"seats"?: int ≥ 1, "apps"?: int ≥ 1}.
	rawModules, ok := m["modules"]
	if !ok || !isObject(rawModules) {
		return nil, false
	}
	var modules map[string]json.RawMessage
	if err := json.Unmarshal(rawModules, &modules); err != nil || len(modules) == 0 {
		return nil, false
	}
	c.modules = map[string]limits{}
	for id, raw := range modules {
		if id == "" || !isObject(raw) {
			return nil, false
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(raw, &fields); err != nil {
			return nil, false
		}
		var l limits
		for _, name := range []string{"seats", "apps"} {
			value, present := fields[name]
			if !present {
				continue
			}
			n, good := intIn(value, 1, math.MaxInt32)
			if !good {
				return nil, false
			}
			if name == "seats" {
				l.seats = &n
			} else {
				l.apps = &n
			}
		}
		c.modules[id] = l
	}
	if _, ok = numberClaim(m, "iat"); !ok {
		return nil, false
	}
	if c.nbf, ok = numberClaim(m, "nbf"); !ok {
		return nil, false
	}
	if c.exp, ok = numberClaim(m, "exp"); !ok || !(c.exp > c.nbf) {
		return nil, false
	}
	if raw, present := m["grace_days"]; present {
		if c.graceDays, ok = intIn(raw, 0, MaxStageDays); !ok {
			return nil, false
		}
	}
	if raw, present := m["read_only_days"]; present {
		if c.readOnly, ok = intIn(raw, 0, MaxStageDays); !ok {
			return nil, false
		}
	}
	return c, true
}

func secondsToTime(seconds float64) time.Time {
	return time.UnixMilli(int64(math.Round(seconds * 1000))).UTC()
}

func lookup(sets []jwk.Set, kid string) (jwk.Key, bool) {
	for _, set := range sets {
		if set == nil {
			continue
		}
		if key, ok := set.LookupKeyID(kid); ok {
			return key, true
		}
	}
	return nil, false
}

// Verify checks a license key for a paid module, with opts.Keys plus opts.TestKeys. The checks run in
// the order of contracts/license-key.md, and the first failure is the reason. It is pure: no network and no I/O.
func Verify(token string, opts Options) Check {
	now := opts.Now
	if now.IsZero() {
		now = time.Now()
	}
	token = strings.TrimSpace(token)
	parts := strings.Split(token, ".")
	// 1. malformed.
	if len(parts) == 0 {
		return refused("malformed")
	}
	headerBytes, ok := decodeSegment(parts[0])
	if !ok {
		return refused("malformed")
	}
	var header map[string]json.RawMessage
	if err := json.Unmarshal(headerBytes, &header); err != nil || header == nil {
		return refused("malformed")
	}
	var alg, typ, kid string
	if json.Unmarshal(header["alg"], &alg) != nil || alg != "EdDSA" ||
		json.Unmarshal(header["typ"], &typ) != nil || typ != LicenseType ||
		json.Unmarshal(header["kid"], &kid) != nil || kid == "" {
		return refused("malformed")
	}
	for _, name := range forbiddenHeaders {
		if _, present := header[name]; present {
			return refused("malformed")
		}
	}
	if len(parts) != 3 {
		return refused("malformed")
	}
	for _, part := range parts {
		if !segmentPattern.MatchString(part) {
			return refused("malformed")
		}
	}
	payload, ok := decodeSegment(parts[1])
	if !ok {
		return refused("malformed")
	}
	c, ok := parseClaims(payload)
	if !ok {
		return refused("malformed")
	}
	// 2. unknown-signer.
	key, ok := lookup([]jwk.Set{opts.Keys, opts.TestKeys}, kid)
	if !ok {
		return refused("unknown-signer")
	}
	// 3. invalid-signature.
	if _, err := jws.Verify([]byte(token), jws.WithKey(jwa.EdDSA(), key)); err != nil {
		return refused("invalid-signature")
	}
	// 4. wrong-scope.
	if c.scopeOrg != "" && opts.OrgID != "" && c.scopeOrg != opts.OrgID {
		return refused("wrong-scope")
	}
	if c.scopeInst != "" && opts.InstallationID != "" && c.scopeInst != opts.InstallationID {
		return refused("wrong-scope")
	}
	terms := Terms{EndsAt: secondsToTime(c.exp), GraceDays: c.graceDays, ReadOnlyDays: c.readOnly}
	// 5. not-yet-valid, with the clock tolerance.
	if secondsToTime(c.nbf).After(now.Add(ClockTolerance)) {
		return refused("not-yet-valid")
	}
	// 6. ended: at or after lockedAt.
	if !now.Before(terms.LockedAt()) {
		return refused("ended")
	}
	l, covered := c.modules[opts.Module]
	if !covered {
		return refused("module-not-covered")
	}
	stage, next := Stage(terms, now)
	return Check{
		Licensed:    true,
		Stage:       stage,
		EndsAt:      terms.EndsAt,
		NextStageAt: next,
		Seats:       l.seats,
		Apps:        l.apps,
		Edition:     c.edition,
		LicenseID:   c.jti,
		Customer:    c.customer,
	}
}
