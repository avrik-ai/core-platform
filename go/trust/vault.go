package trust

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// KeyServiceError is a key service's failure. Temporary ones (unreachable, throttled, the service's own errors) are
// retried at startup.
type KeyServiceError struct {
	Message   string
	Transient bool
}

func (e *KeyServiceError) Error() string   { return e.Message }
func (e *KeyServiceError) Temporary() bool { return e.Transient }

// TransientStatus reports whether an HTTP status, or none (0: no answer), is worth retrying.
func TransientStatus(status int) bool {
	return status == 0 || status == 408 || status == 429 || status >= 500
}

const serviceAccountToken = "/var/run/secrets/kubernetes.io/serviceaccount/token"

type vaultTransit struct {
	getenv func(string) string
	client *http.Client
	base   *url.URL
	err    error

	mu    sync.Mutex
	token string
}

// VaultTransit is HashiCorp Vault's Transit engine, over its HTTP API. The key is "<mount>/<key name>". Settings, as
// Vault's own tools read them: VAULT_ADDR, VAULT_NAMESPACE, VAULT_CACERT, and one way to sign in: VAULT_TOKEN (or
// VAULT_TOKEN_FILE); AppRole with VAULT_ROLE_ID and VAULT_SECRET_ID (or VAULT_SECRET_ID_FILE) at VAULT_APPROLE_MOUNT
// (default approle); or Kubernetes with VAULT_K8S_ROLE and the pod's service-account token (or VAULT_K8S_TOKEN_FILE)
// at VAULT_K8S_MOUNT (default kubernetes). getenv is usually os.Getenv.
func VaultTransit(getenv func(string) string) KeyService {
	service := &vaultTransit{getenv: getenv, client: &http.Client{Timeout: 10 * time.Second}}
	address := strings.TrimSpace(getenv("VAULT_ADDR"))
	if address == "" {
		service.err = &KeyServiceError{Message: "VAULT_ADDR isn't set"}
		return service
	}
	base, err := url.Parse(address)
	if err != nil {
		service.err = &KeyServiceError{Message: "VAULT_ADDR isn't a URL"}
		return service
	}
	service.base = base
	if file := strings.TrimSpace(getenv("VAULT_CACERT")); file != "" {
		pem, err := os.ReadFile(file)
		pool := x509.NewCertPool()
		if err != nil || !pool.AppendCertsFromPEM(pem) {
			service.err = &KeyServiceError{Message: "VAULT_CACERT names " + file + ", which can't be read as certificates"}
			return service
		}
		service.client.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}
	}
	return service
}

func (v *vaultTransit) ID() string { return "vault-transit" }

func (v *vaultTransit) setting(name string) (string, error) {
	if value := strings.TrimSpace(v.getenv(name)); value != "" {
		return value, nil
	}
	file := strings.TrimSpace(v.getenv(name + "_FILE"))
	if file == "" {
		return "", nil
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return "", &KeyServiceError{Message: name + "_FILE names " + file + ", which can't be read"}
	}
	return strings.TrimSpace(string(raw)), nil
}

func (v *vaultTransit) call(ctx context.Context, path string, body any, token string) (map[string]any, error) {
	payload, _ := json.Marshal(body)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, v.base.JoinPath("v1", path).String(), bytes.NewReader(payload))
	if err != nil {
		return nil, &KeyServiceError{Message: err.Error()}
	}
	request.Header.Set("content-type", "application/json")
	if namespace := strings.TrimSpace(v.getenv("VAULT_NAMESPACE")); namespace != "" {
		request.Header.Set("x-vault-namespace", namespace)
	}
	if token != "" {
		request.Header.Set("x-vault-token", token)
	}
	response, err := v.client.Do(request)
	if err != nil {
		return nil, &KeyServiceError{Message: "Vault can't be reached: " + err.Error(), Transient: true}
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	var parsed map[string]any
	_ = json.Unmarshal(raw, &parsed)
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		detail := fmt.Sprintf("HTTP %d", response.StatusCode)
		if errs, ok := parsed["errors"].([]any); ok && len(errs) > 0 {
			parts := make([]string, 0, len(errs))
			for _, e := range errs {
				parts = append(parts, fmt.Sprint(e))
			}
			detail = strings.Join(parts, "; ")
		}
		return nil, &KeyServiceError{Message: "Vault: " + detail, Transient: TransientStatus(response.StatusCode)}
	}
	return parsed, nil
}

func (v *vaultTransit) signIn(ctx context.Context) (string, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.token != "" {
		return v.token, nil
	}
	token, err := v.setting("VAULT_TOKEN")
	if err != nil {
		return "", err
	}
	if token == "" {
		var path string
		var body map[string]string
		if role := strings.TrimSpace(v.getenv("VAULT_ROLE_ID")); role != "" {
			secret, err := v.setting("VAULT_SECRET_ID")
			if err != nil {
				return "", err
			}
			if secret == "" {
				return "", &KeyServiceError{Message: "VAULT_ROLE_ID is set without VAULT_SECRET_ID"}
			}
			mount := strings.TrimSpace(v.getenv("VAULT_APPROLE_MOUNT"))
			if mount == "" {
				mount = "approle"
			}
			path, body = "auth/"+mount+"/login", map[string]string{"role_id": role, "secret_id": secret}
		} else if role := strings.TrimSpace(v.getenv("VAULT_K8S_ROLE")); role != "" {
			file := strings.TrimSpace(v.getenv("VAULT_K8S_TOKEN_FILE"))
			if file == "" {
				file = serviceAccountToken
			}
			jwt, err := os.ReadFile(file)
			if err != nil {
				return "", &KeyServiceError{Message: "The Kubernetes service-account token at " + file + " can't be read"}
			}
			mount := strings.TrimSpace(v.getenv("VAULT_K8S_MOUNT"))
			if mount == "" {
				mount = "kubernetes"
			}
			path, body = "auth/"+mount+"/login", map[string]string{"role": role, "jwt": strings.TrimSpace(string(jwt))}
		} else {
			return "", &KeyServiceError{Message: "No way to sign in to Vault: set VAULT_TOKEN, VAULT_ROLE_ID or VAULT_K8S_ROLE"}
		}
		result, err := v.call(ctx, path, body, "")
		if err != nil {
			return "", err
		}
		auth, _ := result["auth"].(map[string]any)
		token, _ = auth["client_token"].(string)
		if token == "" {
			return "", &KeyServiceError{Message: "Vault's sign-in returned no token"}
		}
	}
	v.token = token
	return token, nil
}

func (v *vaultTransit) Decrypt(ctx context.Context, keyRef string, ciphertext []byte, binding string) ([]byte, error) {
	if v.err != nil {
		return nil, v.err
	}
	slash := strings.LastIndex(keyRef, "/")
	if slash <= 0 || slash == len(keyRef)-1 {
		return nil, &KeyServiceError{Message: fmt.Sprintf("%q isn't a Transit key; write it as <mount>/<key name>", keyRef)}
	}
	token, err := v.signIn(ctx)
	if err != nil {
		return nil, err
	}
	result, err := v.call(ctx, keyRef[:slash]+"/decrypt/"+url.PathEscape(keyRef[slash+1:]), map[string]string{
		"ciphertext":      string(ciphertext),
		"associated_data": base64.StdEncoding.EncodeToString([]byte(binding)),
	}, token)
	if err != nil {
		return nil, err
	}
	data, _ := result["data"].(map[string]any)
	plaintext, _ := data["plaintext"].(string)
	raw, decodeErr := base64.StdEncoding.DecodeString(plaintext)
	if plaintext == "" || decodeErr != nil {
		return nil, &KeyServiceError{Message: "Vault returned no plaintext"}
	}
	return raw, nil
}
