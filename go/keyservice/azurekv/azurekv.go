// Package azurekv lets a core-platform backend unwrap its secrets with Azure Key Vault. It satisfies
// trust.KeyService (github.com/avrik-ai/core-platform/go/trust) without importing it:
//
//	service, err := azurekv.New()
//	secrets, err := trust.EnvSecretsWith(ctx, service)
//
// The key is an RSA key's versioned URL, https://<vault>.vault.azure.net/keys/<name>/<version>, as wrapping recorded
// it, unwrapped with RSA-OAEP-256. RSA-OAEP has no associated data; the binding is checked inside the plaintext.
// Credentials come from DefaultAzureCredential.
package azurekv

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"sync"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
	"github.com/Azure/azure-sdk-for-go/sdk/azidentity"
	"github.com/Azure/azure-sdk-for-go/sdk/security/keyvault/azkeys"
)

// API is the part of the Key Vault client this uses, so tests can pass a fake.
type API interface {
	UnwrapKey(ctx context.Context, name, version string, parameters azkeys.KeyOperationParameters,
		options *azkeys.UnwrapKeyOptions) (azkeys.UnwrapKeyResponse, error)
}

// Service unwraps with Azure Key Vault.
type Service struct {
	credential azcore.TokenCredential
	newClient  func(vaultURL string) (API, error)

	mu      sync.Mutex
	clients map[string]API
}

// New uses DefaultAzureCredential.
func New() (*Service, error) {
	credential, err := azidentity.NewDefaultAzureCredential(nil)
	if err != nil {
		return nil, err
	}
	return NewWithCredential(credential), nil
}

// NewWithCredential uses the credential given.
func NewWithCredential(credential azcore.TokenCredential) *Service {
	return &Service{credential: credential, clients: map[string]API{}, newClient: func(vaultURL string) (API, error) {
		return azkeys.NewClient(vaultURL, credential, nil)
	}}
}

// NewFromClients uses newClient for each vault, so tests can pass a fake.
func NewFromClients(newClient func(vaultURL string) (API, error)) *Service {
	return &Service{newClient: newClient, clients: map[string]API{}}
}

// ID is the key service's name in wrapped values.
func (s *Service) ID() string { return "azure-key-vault" }

// Error is a Key Vault failure. Temporary ones are retried at startup.
type Error struct {
	Message   string
	Transient bool
}

func (e *Error) Error() string   { return e.Message }
func (e *Error) Temporary() bool { return e.Transient }

func (s *Service) client(vaultURL string) (API, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if client, ok := s.clients[vaultURL]; ok {
		return client, nil
	}
	client, err := s.newClient(vaultURL)
	if err != nil {
		return nil, err
	}
	s.clients[vaultURL] = client
	return client, nil
}

// Decrypt unwraps ciphertext with the key keyRef. The binding is checked by the caller, inside the plaintext.
func (s *Service) Decrypt(ctx context.Context, keyRef string, ciphertext []byte, _ string) ([]byte, error) {
	parsed, err := url.Parse(keyRef)
	var parts []string
	if err == nil {
		parts = strings.Split(strings.Trim(parsed.Path, "/"), "/")
	}
	if err != nil || parsed.Scheme != "https" || len(parts) < 2 || len(parts) > 3 || parts[0] != "keys" {
		return nil, &Error{Message: keyRef + " isn't a Key Vault key URL, https://<vault>.vault.azure.net/keys/<name>/<version>"}
	}
	version := ""
	if len(parts) == 3 {
		version = parts[2]
	}
	client, err := s.client(parsed.Scheme + "://" + parsed.Host)
	if err != nil {
		return nil, &Error{Message: err.Error()}
	}
	algorithm := azkeys.EncryptionAlgorithmRSAOAEP256
	out, err := client.UnwrapKey(ctx, parts[1], version, azkeys.KeyOperationParameters{Algorithm: &algorithm, Value: ciphertext}, nil)
	if err != nil {
		var response *azcore.ResponseError
		if errors.As(err, &response) {
			status := response.StatusCode
			return nil, &Error{Message: err.Error(), Transient: status == 408 || status == 429 || status >= 500}
		}
		// Credentials that are wrong or missing don't fix themselves; anything else without an answer may.
		var failed *azidentity.AuthenticationFailedError
		var required *azidentity.AuthenticationRequiredError
		permanent := errors.As(err, &failed) || errors.As(err, &required) || errors.Is(err, context.Canceled)
		return nil, &Error{Message: err.Error(), Transient: !permanent}
	}
	if len(out.Result) == 0 {
		return nil, &Error{Message: "Key Vault returned no plaintext"}
	}
	return out.Result, nil
}
