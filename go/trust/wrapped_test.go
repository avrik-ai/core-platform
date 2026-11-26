package trust

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

type wrappedFixtures struct {
	Fake struct {
		Provider string `json:"provider"`
		Seed     string `json:"seed"`
	} `json:"fake"`
	Settings map[string]string `json:"settings"`
	Expected struct {
		SigningSeedByte byte   `json:"signingSeedByte"`
		BundleKey       string `json:"bundleKey"`
	} `json:"expected"`
	Refusals []struct {
		Name     string            `json:"name"`
		Settings map[string]string `json:"settings"`
	} `json:"refusals"`
}

// fakeService is the console's fake key service (src/server/trust/key-services/fake.ts): AES-256-GCM with the key
// SHA-256(seed), nonce || output || tag, and keyRef + "\n" + binding as associated data.
type fakeService struct {
	id    string
	key   []byte
	calls int
	fail  []error
}

func (f *fakeService) ID() string { return f.id }

func (f *fakeService) Decrypt(_ context.Context, keyRef string, ciphertext []byte, binding string) ([]byte, error) {
	f.calls++
	if len(f.fail) > 0 {
		err := f.fail[0]
		f.fail = f.fail[1:]
		return nil, err
	}
	block, _ := aes.NewCipher(f.key)
	gcm, _ := cipher.NewGCM(block)
	if len(ciphertext) < 28 {
		return nil, &KeyServiceError{Message: "too short"}
	}
	plain, err := gcm.Open(nil, ciphertext[:12], ciphertext[12:], []byte(keyRef+"\n"+binding))
	if err != nil {
		return nil, &KeyServiceError{Message: "doesn't decrypt"}
	}
	return plain, nil
}

func loadWrapped(t *testing.T) (wrappedFixtures, *fakeService) {
	t.Helper()
	raw, err := os.ReadFile("testdata/wrapped.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures wrappedFixtures
	if err := json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	key := sha256.Sum256([]byte(fixtures.Fake.Seed))
	return fixtures, &fakeService{id: fixtures.Fake.Provider, key: key[:]}
}

func parse(settings map[string]string, services ...KeyService) (*Secrets, error) {
	return ParseSecretsWith(context.Background(), settings["CORE_PLATFORM_BACKEND_ID"], settings["CORE_PLATFORM_BACKEND_KEY"],
		settings["CORE_PLATFORM_BUNDLE_KEY"], settings["CORE_PLATFORM_ROOT_PUBLIC_KEY"], services...)
}

func TestWrappedSettingsUnwrapToTheConsolesSecrets(t *testing.T) {
	fixtures, service := loadWrapped(t)
	secrets, err := parse(fixtures.Settings, service)
	if err != nil {
		t.Fatal(err)
	}
	want := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{fixtures.Expected.SigningSeedByte}, 32))
	if !secrets.SigningKey.Equal(want) {
		t.Fatal("the signing key isn't the one the console wrapped")
	}
	plain, err := ParseBundleKeys(fixtures.Expected.BundleKey)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(secrets.BundleKeys[1], plain[1]) {
		t.Fatal("the bundle key isn't the one the console wrapped")
	}
	if service.calls != 2 {
		t.Fatalf("unwrapped %d times, want once per value", service.calls)
	}
}

func TestWrappedSettingsRefuseWhatTheConsoleRefuses(t *testing.T) {
	fixtures, service := loadWrapped(t)
	for _, refusal := range fixtures.Refusals {
		if _, err := parse(refusal.Settings, service); err == nil {
			t.Errorf("%s: accepted", refusal.Name)
		} else if !errors.Is(err, ErrKeyUnavailable) && !strings.Contains(err.Error(), "must be") {
			t.Errorf("%s: %v", refusal.Name, err)
		}
	}
}

func TestWrappedSettingsNameTheMissingKeyService(t *testing.T) {
	fixtures, _ := loadWrapped(t)
	_, err := parse(fixtures.Settings)
	if err == nil || !strings.Contains(err.Error(), "go/keyservice/awskms") {
		t.Fatalf("want a message naming the module to import, got %v", err)
	}
}

func TestWrappedSettingsRetryTransientFailuresThenRefuse(t *testing.T) {
	fixtures, service := loadWrapped(t)
	previous := RetryWindow
	RetryWindow = 1200 * time.Millisecond
	defer func() { RetryWindow = previous }()

	service.fail = []error{&KeyServiceError{Message: "unavailable", Transient: true}}
	if _, err := parse(fixtures.Settings, service); err != nil {
		t.Fatalf("one transient failure should be retried: %v", err)
	}
	service.fail = nil
	for range 20 {
		service.fail = append(service.fail, &KeyServiceError{Message: "unavailable", Transient: true})
	}
	if _, err := parse(fixtures.Settings, service); err == nil || !strings.Contains(err.Error(), "after trying for") {
		t.Fatalf("want a refusal after the retry window, got %v", err)
	}
	service.fail = []error{&KeyServiceError{Message: "access denied"}}
	started := time.Now()
	if _, err := parse(fixtures.Settings, service); err == nil || time.Since(started) > 200*time.Millisecond {
		t.Fatalf("a permanent failure should refuse at once, got %v", err)
	}
}

func TestPlainSettingsStillParse(t *testing.T) {
	fixtures, _ := loadWrapped(t)
	settings := map[string]string{}
	for k, v := range fixtures.Settings {
		settings[k] = v
	}
	settings["CORE_PLATFORM_BACKEND_KEY"] = "cbs1." + b64.EncodeToString(bytes.Repeat([]byte{0x22}, 32))
	settings["CORE_PLATFORM_BUNDLE_KEY"] = fixtures.Expected.BundleKey
	if _, err := parse(settings); err != nil {
		t.Fatal(err)
	}
}

func TestVaultTransitDecryptsWithTheBindingAsAssociatedData(t *testing.T) {
	var seen []map[string]string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		body["path"] = r.URL.Path
		body["token"] = r.Header.Get("x-vault-token")
		seen = append(seen, body)
		switch {
		case strings.HasSuffix(r.URL.Path, "/login"):
			_, _ = w.Write([]byte(`{"auth":{"client_token":"signed-in"}}`))
		case strings.Contains(r.URL.Path, "/decrypt/"):
			_, _ = w.Write([]byte(`{"data":{"plaintext":"AQID"}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	env := map[string]string{"VAULT_ADDR": server.URL, "VAULT_ROLE_ID": "role", "VAULT_SECRET_ID": "secret"}
	service := VaultTransit(func(name string) string { return env[name] })
	plain, err := service.Decrypt(context.Background(), "transit/core-platform", []byte("vault:v1:abc"), "installation:1")
	if err != nil || !bytes.Equal(plain, []byte{1, 2, 3}) {
		t.Fatalf("got %v, %v", plain, err)
	}
	if seen[0]["path"] != "/v1/auth/approle/login" || seen[0]["role_id"] != "role" {
		t.Fatalf("sign-in: %v", seen[0])
	}
	if seen[1]["path"] != "/v1/transit/decrypt/core-platform" || seen[1]["token"] != "signed-in" ||
		seen[1]["associated_data"] != "aW5zdGFsbGF0aW9uOjE=" || seen[1]["ciphertext"] != "vault:v1:abc" {
		t.Fatalf("decrypt: %v", seen[1])
	}
}

func TestVaultTransitRetriesSealedVaultsNotRefusals(t *testing.T) {
	for status, transient := range map[int]bool{503: true, 403: false, 429: true, 400: false} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"errors":["nope"]}`))
		}))
		env := map[string]string{"VAULT_ADDR": server.URL, "VAULT_TOKEN": "t"}
		_, err := VaultTransit(func(name string) string { return env[name] }).
			Decrypt(context.Background(), "transit/k", []byte("x"), "b")
		var serviceErr *KeyServiceError
		if !errors.As(err, &serviceErr) || serviceErr.Temporary() != transient {
			t.Errorf("status %d: got %v", status, err)
		}
		server.Close()
	}
}
