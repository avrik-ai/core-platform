package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/lestrrat-go/jwx/v3/jwa"
	"github.com/lestrrat-go/jwx/v3/jwk"
	"github.com/lestrrat-go/jwx/v3/jws"
	"github.com/lestrrat-go/jwx/v3/jwt"
)

// ErrInvalidToken is wrapped by every verification failure.
var ErrInvalidToken = errors.New("core-platform: invalid token")

// MaxClockSkew is the most clock difference a Verifier tolerates.
const MaxClockSkew = 60 * time.Second

// unknownKeyRefreshEvery limits refreshes caused by tokens naming a key the cached set doesn't have.
const unknownKeyRefreshEvery = 10 * time.Second

// Claims are a verified token's claims (specs/003-authentication/contracts/http.md, "Short-lived token claims").
type Claims struct {
	// Subject is the user or service account id (sub).
	Subject string
	// SubjectType is "user" or "service_account" (sub_type).
	SubjectType string
	// Org is the org id.
	Org string
	// App is the App id, or empty when the token isn't limited to an App.
	App string
	// Modules are the App's enabled modules, empty without an App.
	Modules []string
	// Via is the credential exchanged: "session", "api_key" or "personal_token".
	Via string
	// ExpiresAt is when the token stops being valid (exp).
	ExpiresAt time.Time
	// ID is unique per token (jti).
	ID string
}

// VerifierOptions configure a Verifier.
type VerifierOptions struct {
	// Issuer is the installation's URL. It's also the expected audience.
	Issuer string
	// KeySource returns the published keys as a JWKS document. A platform backend passes its
	// authz.DatabaseSource's TokenKeys, which reads them from the console's database and checks their signature;
	// then nothing calls the console. Without it, the keys come from JWKSURL.
	KeySource func(ctx context.Context) ([]byte, error)
	// JWKSURL defaults to Issuer + "/api/core-platform/v1/auth/jwks". Ignored when KeySource is set.
	JWKSURL string
	// RefreshInterval defaults to 10 minutes. A failed refresh keeps the last good set.
	RefreshInterval time.Duration
	// ClockSkew defaults to, and is at most, 60 seconds.
	ClockSkew time.Duration
	// HTTPClient defaults to a client with a 10-second timeout.
	HTTPClient *http.Client
}

// Verifier checks tokens against the installation's published keys, without calling the platform per request.
type Verifier struct {
	issuer   string
	source   func(ctx context.Context) ([]byte, error)
	jwksURL  string
	skew     time.Duration
	client   *http.Client
	now      func() time.Time
	mu       sync.RWMutex
	keys     jwk.Set
	lastKick time.Time
}

// NewVerifier fetches the published keys once, and refreshes them in the background until ctx ends.
func NewVerifier(ctx context.Context, options VerifierOptions) (*Verifier, error) {
	issuer := strings.TrimSuffix(options.Issuer, "/")
	if issuer == "" {
		return nil, errors.New("core-platform: VerifierOptions.Issuer is required")
	}
	v := &Verifier{
		issuer:  issuer,
		source:  options.KeySource,
		jwksURL: options.JWKSURL,
		skew:    options.ClockSkew,
		client:  options.HTTPClient,
		now:     time.Now,
	}
	if v.jwksURL == "" {
		v.jwksURL = issuer + "/api/core-platform/v1/auth/jwks"
	}
	if v.skew <= 0 || v.skew > MaxClockSkew {
		v.skew = MaxClockSkew
	}
	if v.client == nil {
		v.client = &http.Client{Timeout: 10 * time.Second}
	}
	interval := options.RefreshInterval
	if interval <= 0 {
		interval = 10 * time.Minute
	}
	if err := v.refresh(ctx); err != nil {
		return nil, err
	}
	go v.refreshEvery(ctx, interval)
	return v, nil
}

func (v *Verifier) refreshEvery(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			// A failure keeps the last good set, so tokens keep verifying while the platform is down (SC-004).
			_ = v.refresh(ctx)
		}
	}
}

func (v *Verifier) refresh(ctx context.Context) error {
	if v.source != nil {
		body, err := v.source(ctx)
		if err != nil {
			return fmt.Errorf("core-platform: reading the published keys: %w", err)
		}
		return v.use(body)
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, v.jwksURL, nil)
	if err != nil {
		return fmt.Errorf("core-platform: fetching the published keys: %w", err)
	}
	response, err := v.client.Do(request)
	if err != nil {
		return fmt.Errorf("core-platform: fetching the published keys: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("core-platform: fetching the published keys: HTTP %d", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("core-platform: reading the published keys: %w", err)
	}
	return v.use(body)
}

func (v *Verifier) use(body []byte) error {
	set, err := jwk.Parse(body)
	if err != nil {
		return fmt.Errorf("core-platform: parsing the published keys: %w", err)
	}
	v.mu.Lock()
	v.keys = set
	v.mu.Unlock()
	return nil
}

func (v *Verifier) key(kid string) (jwk.Key, bool) {
	v.mu.RLock()
	defer v.mu.RUnlock()
	return v.keys.LookupKeyID(kid)
}

// keyFor finds the key a token names. An unknown key refreshes the set once, rate limited, so tokens signed with a
// newly rotated key verify without waiting for the next refresh (SC-005).
func (v *Verifier) keyFor(ctx context.Context, kid string) (jwk.Key, bool) {
	if key, ok := v.key(kid); ok {
		return key, true
	}
	v.mu.Lock()
	allowed := v.now().Sub(v.lastKick) >= unknownKeyRefreshEvery
	if allowed {
		v.lastKick = v.now()
	}
	v.mu.Unlock()
	if !allowed || v.refresh(ctx) != nil {
		return nil, false
	}
	return v.key(kid)
}

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidToken, fmt.Sprintf(format, args...))
}

// Verify checks a token's signature, issuer, audience and expiry, and returns its claims. Only EdDSA is accepted.
func (v *Verifier) Verify(ctx context.Context, token string) (*Claims, error) {
	message, err := jws.ParseString(token)
	if err != nil {
		return nil, invalid("malformed")
	}
	signatures := message.Signatures()
	if len(signatures) != 1 {
		return nil, invalid("expected one signature")
	}
	headers := signatures[0].ProtectedHeaders()
	alg, ok := headers.Algorithm()
	if !ok || alg != jwa.EdDSA() {
		return nil, invalid("algorithm %v isn't EdDSA", alg)
	}
	kid, ok := headers.KeyID()
	if !ok || kid == "" {
		return nil, invalid("no key id")
	}
	key, ok := v.keyFor(ctx, kid)
	if !ok {
		return nil, invalid("unknown key %q", kid)
	}

	parsed, err := jwt.Parse(
		[]byte(token),
		jwt.WithKey(jwa.EdDSA(), key),
		jwt.WithValidate(true),
		jwt.WithIssuer(v.issuer),
		jwt.WithAudience(v.issuer),
		jwt.WithAcceptableSkew(v.skew),
		jwt.WithClock(jwt.ClockFunc(v.now)),
	)
	if err != nil {
		return nil, invalid("%v", err)
	}
	// A token issued in the future is not yet valid, even within the expiry.
	if issuedAt, ok := parsed.IssuedAt(); !ok || issuedAt.After(v.now().Add(v.skew)) {
		return nil, invalid("not yet valid")
	}
	return claimsOf(parsed)
}

func claimsOf(token jwt.Token) (*Claims, error) {
	claims := &Claims{}
	var ok bool
	if claims.Subject, ok = token.Subject(); !ok || claims.Subject == "" {
		return nil, invalid("no subject")
	}
	if claims.ExpiresAt, ok = token.Expiration(); !ok {
		return nil, invalid("no expiry")
	}
	claims.ID, _ = token.JwtID()
	if err := token.Get("sub_type", &claims.SubjectType); err != nil ||
		(claims.SubjectType != "user" && claims.SubjectType != "service_account") {
		return nil, invalid("sub_type must be user or service_account")
	}
	if err := token.Get("org", &claims.Org); err != nil || claims.Org == "" {
		return nil, invalid("no org")
	}
	if err := token.Get("via", &claims.Via); err != nil {
		return nil, invalid("no via")
	}
	// app is null for a token that isn't limited to an App.
	var app any
	if err := token.Get("app", &app); err == nil {
		if text, isText := app.(string); isText {
			claims.App = text
		}
	}
	var modules []any
	if err := token.Get("modules", &modules); err == nil {
		for _, module := range modules {
			if text, isText := module.(string); isText {
				claims.Modules = append(claims.Modules, text)
			}
		}
	}
	if claims.Modules == nil {
		claims.Modules = []string{}
	}
	return claims, nil
}

type contextKey struct{}

// Middleware puts the verified *Claims in the request context, or responds 401.
func (v *Verifier) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := r.Header.Get("Authorization")
		token, found := strings.CutPrefix(header, "Bearer ")
		if !found || token == "" {
			unauthorized(w)
			return
		}
		claims, err := v.Verify(r.Context(), token)
		if err != nil {
			unauthorized(w)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), contextKey{}, claims)))
	})
}

func unauthorized(w http.ResponseWriter) {
	w.Header().Set("WWW-Authenticate", `Bearer realm="core-platform"`)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusUnauthorized)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": "unauthenticated", "message": "Send a valid token."})
}

// ClaimsFromContext returns the claims Middleware verified for this request.
func ClaimsFromContext(ctx context.Context) (*Claims, bool) {
	claims, ok := ctx.Value(contextKey{}).(*Claims)
	return claims, ok
}
