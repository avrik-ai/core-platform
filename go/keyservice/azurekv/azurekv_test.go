package azurekv

import (
	"context"
	"errors"
	"testing"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
	"github.com/Azure/azure-sdk-for-go/sdk/security/keyvault/azkeys"
)

type fakeVault struct {
	name, version string
	algorithm     azkeys.EncryptionAlgorithm
	err           error
}

func (f *fakeVault) UnwrapKey(_ context.Context, name, version string, p azkeys.KeyOperationParameters,
	_ *azkeys.UnwrapKeyOptions) (azkeys.UnwrapKeyResponse, error) {
	f.name, f.version, f.algorithm = name, version, *p.Algorithm
	if f.err != nil {
		return azkeys.UnwrapKeyResponse{}, f.err
	}
	return azkeys.UnwrapKeyResponse{KeyOperationResult: azkeys.KeyOperationResult{Result: []byte{1, 2, 3}}}, nil
}

func TestDecryptUnwrapsWithTheVersionWrappingRecorded(t *testing.T) {
	fake := &fakeVault{}
	var vault string
	service := NewFromClients(func(url string) (API, error) { vault = url; return fake, nil })
	plain, err := service.Decrypt(context.Background(), "https://v.vault.azure.net/keys/cp/abc123", []byte{9}, "b")
	if err != nil || len(plain) != 3 {
		t.Fatalf("got %v, %v", plain, err)
	}
	if vault != "https://v.vault.azure.net" || fake.name != "cp" || fake.version != "abc123" ||
		fake.algorithm != azkeys.EncryptionAlgorithmRSAOAEP256 {
		t.Fatalf("vault %s, %+v", vault, fake)
	}
	for _, bad := range []string{"http://v/keys/cp", "https://v\x01.vault.azure.net/keys/k/1", "https://v/secrets/k"} {
		var e *Error
		if _, err := service.Decrypt(context.Background(), bad, []byte{9}, "b"); !errors.As(err, &e) || e.Temporary() {
			t.Fatalf("%q: want a permanent refusal, got %v", bad, err)
		}
	}
}

func TestFailuresAreRetriedOnlyWhenTransient(t *testing.T) {
	for status, want := range map[int]bool{429: true, 503: true, 403: false, 404: false} {
		fake := &fakeVault{err: &azcore.ResponseError{StatusCode: status}}
		service := NewFromClients(func(string) (API, error) { return fake, nil })
		_, err := service.Decrypt(context.Background(), "https://v.vault.azure.net/keys/cp/1", []byte{1}, "b")
		var e *Error
		if !errors.As(err, &e) || e.Temporary() != want {
			t.Errorf("%d: got %v", status, err)
		}
	}
}
