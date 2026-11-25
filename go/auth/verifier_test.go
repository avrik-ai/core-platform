package auth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Fixtures written by tests/db/auth/token-fixtures.test.ts with the real signer.
type fixture struct {
	Name     string         `json:"name"`
	Token    string         `json:"token"`
	VerifyAt time.Time      `json:"verifyAt"`
	JWKS     string         `json:"jwks"`
	Valid    bool           `json:"valid"`
	Claims   map[string]any `json:"claims"`
}

type fixtures struct {
	Issuer string    `json:"issuer"`
	Cases  []fixture `json:"cases"`
}

func load(t *testing.T) fixtures {
	t.Helper()
	data, err := os.ReadFile("testdata/tokens.json")
	if err != nil {
		t.Fatal(err)
	}
	var loaded fixtures
	if err := json.Unmarshal(data, &loaded); err != nil {
		t.Fatal(err)
	}
	return loaded
}

func keySet(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile("testdata/jwks-" + name + ".json")
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// keyServer serves one of the published key sets, can be switched or stopped, and counts requests.
type keyServer struct {
	*httptest.Server
	mu       sync.Mutex
	body     []byte
	down     bool
	requests atomic.Int32
}

func newKeyServer(t *testing.T, body []byte) *keyServer {
	server := &keyServer{body: body}
	server.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		server.requests.Add(1)
		server.mu.Lock()
		defer server.mu.Unlock()
		if server.down {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(server.body)
	}))
	t.Cleanup(server.Close)
	return server
}

func (s *keyServer) serve(body []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.body = body
}

func (s *keyServer) stop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.down = true
}

func newTestVerifier(t *testing.T, issuer string, server *keyServer, at time.Time) *Verifier {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	verifier, err := NewVerifier(ctx, VerifierOptions{Issuer: issuer, JWKSURL: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	verifier.now = func() time.Time { return at }
	return verifier
}

func TestFixtures(t *testing.T) {
	loaded := load(t)
	for _, test := range loaded.Cases {
		t.Run(test.Name, func(t *testing.T) {
			server := newKeyServer(t, keySet(t, test.JWKS))
			verifier := newTestVerifier(t, loaded.Issuer, server, test.VerifyAt)
			// A backend that fetched before the rotation sees the new key once the platform publishes it.
			server.serve(keySet(t, "after"))
			claims, err := verifier.Verify(context.Background(), test.Token)
			if test.Valid {
				if err != nil {
					t.Fatalf("expected a valid token, got %v", err)
				}
				for name, want := range map[string]any{
					"sub": claims.Subject, "sub_type": claims.SubjectType, "org": claims.Org, "via": claims.Via, "jti": claims.ID,
				} {
					if test.Claims[name] != want {
						t.Errorf("%s = %v, want %v", name, want, test.Claims[name])
					}
				}
				if app, _ := test.Claims["app"].(string); app != claims.App {
					t.Errorf("app = %q, want %q", claims.App, app)
				}
				if len(claims.Modules) != len(test.Claims["modules"].([]any)) {
					t.Errorf("modules = %v, want %v", claims.Modules, test.Claims["modules"])
				}
				if claims.ExpiresAt.Unix() != int64(test.Claims["exp"].(float64)) {
					t.Errorf("exp = %v", claims.ExpiresAt)
				}
				return
			}
			if !errors.Is(err, ErrInvalidToken) {
				t.Fatalf("expected ErrInvalidToken, got %v", err)
			}
		})
	}
}

func find(t *testing.T, loaded fixtures, name string) fixture {
	t.Helper()
	for _, test := range loaded.Cases {
		if test.Name == name {
			return test
		}
	}
	t.Fatalf("no fixture %q", name)
	return fixture{}
}

func TestKeepsVerifyingWithThePlatformStopped(t *testing.T) {
	loaded := load(t)
	valid := find(t, loaded, "valid")
	server := newKeyServer(t, keySet(t, "before"))
	verifier := newTestVerifier(t, loaded.Issuer, server, valid.VerifyAt)
	server.stop()
	// A failed refresh keeps the last good set (SC-004).
	if err := verifier.refresh(context.Background()); err == nil {
		t.Fatal("expected the refresh to fail with the platform stopped")
	}
	for _, offset := range []time.Duration{0, 5 * time.Minute, 13 * time.Minute} {
		verifier.now = func() time.Time { return valid.VerifyAt.Add(offset) }
		if _, err := verifier.Verify(context.Background(), valid.Token); err != nil {
			t.Fatalf("at +%v: %v", offset, err)
		}
	}
}

func TestRotation(t *testing.T) {
	loaded := load(t)
	after := find(t, loaded, "signed-after-rotation")
	server := newKeyServer(t, keySet(t, "before"))
	verifier := newTestVerifier(t, loaded.Issuer, server, after.VerifyAt)
	fetches := server.requests.Load()

	// The new key isn't published yet, so the token is refused after one refresh.
	if _, err := verifier.Verify(context.Background(), after.Token); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("expected ErrInvalidToken before the new key is published, got %v", err)
	}
	if got := server.requests.Load() - fetches; got != 1 {
		t.Fatalf("an unknown key should refresh once, refreshed %d times", got)
	}
	// Further unknown-key tokens within the rate limit don't refresh again.
	if _, err := verifier.Verify(context.Background(), after.Token); err == nil {
		t.Fatal("expected a refusal")
	}
	if got := server.requests.Load() - fetches; got != 1 {
		t.Fatalf("refreshes should be rate limited, refreshed %d times", got)
	}

	// Once published, the next unknown-key token after the limit refreshes and verifies (SC-005).
	server.serve(keySet(t, "after"))
	later := after.VerifyAt.Add(unknownKeyRefreshEvery)
	verifier.now = func() time.Time { return later }
	if _, err := verifier.Verify(context.Background(), after.Token); err != nil {
		t.Fatalf("expected the rotated key to verify, got %v", err)
	}

	// Tokens signed with the previous key still verify against the new set.
	before := find(t, loaded, "signed-before-rotation")
	verifier.now = func() time.Time { return before.VerifyAt }
	if _, err := verifier.Verify(context.Background(), before.Token); err != nil {
		t.Fatalf("expected the old key to keep verifying, got %v", err)
	}
}

func encode(value any) string {
	data, _ := json.Marshal(value)
	return base64.RawURLEncoding.EncodeToString(data)
}

func TestRejectsOtherAlgorithms(t *testing.T) {
	loaded := load(t)
	valid := find(t, loaded, "valid")
	server := newKeyServer(t, keySet(t, "before"))
	verifier := newTestVerifier(t, loaded.Issuer, server, valid.VerifyAt)
	parts := strings.Split(valid.Token, ".")
	var header map[string]any
	data, _ := base64.RawURLEncoding.DecodeString(parts[0])
	_ = json.Unmarshal(data, &header)
	for _, alg := range []string{"HS256", "none", "ES256", "RS256"} {
		header["alg"] = alg
		forged := encode(header) + "." + parts[1] + "." + parts[2]
		if _, err := verifier.Verify(context.Background(), forged); !errors.Is(err, ErrInvalidToken) {
			t.Errorf("%s: expected ErrInvalidToken, got %v", alg, err)
		}
	}
}

func TestClockSkewIsAtMostSixtySeconds(t *testing.T) {
	loaded := load(t)
	valid := find(t, loaded, "valid")
	server := newKeyServer(t, keySet(t, "before"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	verifier, err := NewVerifier(ctx, VerifierOptions{Issuer: loaded.Issuer, JWKSURL: server.URL, ClockSkew: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	expiry := time.Unix(int64(valid.Claims["exp"].(float64)), 0)
	verifier.now = func() time.Time { return expiry.Add(59 * time.Second) }
	if _, err := verifier.Verify(context.Background(), valid.Token); err != nil {
		t.Fatalf("within 60 seconds of expiry: %v", err)
	}
	verifier.now = func() time.Time { return expiry.Add(2 * time.Minute) }
	if _, err := verifier.Verify(context.Background(), valid.Token); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("2 minutes past expiry: expected ErrInvalidToken, got %v", err)
	}
}

func TestMiddleware(t *testing.T) {
	loaded := load(t)
	valid := find(t, loaded, "valid")
	server := newKeyServer(t, keySet(t, "before"))
	verifier := newTestVerifier(t, loaded.Issuer, server, valid.VerifyAt)
	handler := verifier.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, ok := ClaimsFromContext(r.Context())
		if !ok {
			t.Error("no claims in the context")
			return
		}
		_, _ = w.Write([]byte(claims.Org))
	}))
	for _, test := range []struct {
		name, header string
		status       int
	}{
		{"valid", "Bearer " + valid.Token, http.StatusOK},
		{"missing", "", http.StatusUnauthorized},
		{"not bearer", "Basic abc", http.StatusUnauthorized},
		{"expired", "Bearer " + find(t, loaded, "expired").Token, http.StatusUnauthorized},
		{"tampered", "Bearer " + find(t, loaded, "tampered").Token, http.StatusUnauthorized},
	} {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, "/", nil)
			if test.header != "" {
				request.Header.Set("Authorization", test.header)
			}
			recorder := httptest.NewRecorder()
			handler.ServeHTTP(recorder, request)
			if recorder.Code != test.status {
				t.Fatalf("status %d, want %d", recorder.Code, test.status)
			}
			if test.status == http.StatusUnauthorized && recorder.Header().Get("WWW-Authenticate") == "" {
				t.Error("a 401 needs a WWW-Authenticate header")
			}
			if test.status == http.StatusUnauthorized &&
				strings.TrimSpace(recorder.Body.String()) != `{"error":"unauthenticated","message":"Send a valid token."}` {
				t.Errorf("body %q, want the platform's error shape", recorder.Body.String())
			}
			if test.status == http.StatusOK && recorder.Body.String() != valid.Claims["org"] {
				t.Errorf("body %q, want the org", recorder.Body.String())
			}
		})
	}
}

func TestNewVerifierNeedsTheKeys(t *testing.T) {
	server := newKeyServer(t, nil)
	server.stop()
	if _, err := NewVerifier(context.Background(), VerifierOptions{Issuer: "https://x.example", JWKSURL: server.URL}); err == nil {
		t.Fatal("expected an error when the keys can't be fetched")
	}
	if _, err := NewVerifier(context.Background(), VerifierOptions{}); err == nil {
		t.Fatal("expected an error without an issuer")
	}
}

// A platform backend reads the keys from the console's database through a KeySource, and never calls the console.
func TestKeySource(t *testing.T) {
	loaded := load(t)
	var reads atomic.Int32
	for _, test := range loaded.Cases {
		if !test.Valid {
			continue
		}
		body := keySet(t, test.JWKS)
		verifier, err := NewVerifier(context.Background(), VerifierOptions{
			Issuer: loaded.Issuer,
			KeySource: func(context.Context) ([]byte, error) {
				reads.Add(1)
				return body, nil
			},
			JWKSURL: "http://127.0.0.1:1/never",
		})
		if err != nil {
			t.Fatal(err)
		}
		verifier.now = func() time.Time { return test.VerifyAt }
		if _, err := verifier.Verify(context.Background(), test.Token); err != nil {
			t.Fatalf("%s: %v", test.Name, err)
		}
		break
	}
	if reads.Load() == 0 {
		t.Fatal("the key source wasn't read")
	}
	if _, err := NewVerifier(context.Background(), VerifierOptions{
		Issuer:    loaded.Issuer,
		KeySource: func(context.Context) ([]byte, error) { return nil, errors.New("no manifest") },
	}); err == nil {
		t.Fatal("a verifier started with no keys")
	}
}
