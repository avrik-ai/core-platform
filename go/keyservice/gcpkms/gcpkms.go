// Package gcpkms lets a core-platform backend unwrap its secrets with Google Cloud KMS. It satisfies
// trust.KeyService (github.com/avrik-ai/core-platform/go/trust) without importing it:
//
//	service, err := gcpkms.New(ctx)
//	secrets, err := trust.EnvSecretsWith(ctx, service)
//
// The key is a symmetric CryptoKey's resource name; the binding is the additional authenticated data. Credentials come
// from Application Default Credentials.
package gcpkms

import (
	"context"
	"errors"

	kms "cloud.google.com/go/kms/apiv1"
	"cloud.google.com/go/kms/apiv1/kmspb"
	"github.com/googleapis/gax-go/v2"
	"google.golang.org/api/option"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// API is the part of the KMS client this uses, so tests can pass a fake.
type API interface {
	Decrypt(ctx context.Context, req *kmspb.DecryptRequest, opts ...gax.CallOption) (*kmspb.DecryptResponse, error)
}

// Service unwraps with Google Cloud KMS.
type Service struct{ client API }

// New creates a KMS client with Application Default Credentials.
func New(ctx context.Context, opts ...option.ClientOption) (*Service, error) {
	client, err := kms.NewKeyManagementClient(ctx, opts...)
	if err != nil {
		return nil, err
	}
	return &Service{client: client}, nil
}

// NewFromClient uses a KMS client the caller configured.
func NewFromClient(client API) *Service { return &Service{client: client} }

// ID is the key service's name in wrapped values.
func (s *Service) ID() string { return "gcp-kms" }

// Error is a Cloud KMS failure. Temporary ones are retried at startup.
type Error struct {
	Message   string
	Transient bool
}

func (e *Error) Error() string   { return e.Message }
func (e *Error) Temporary() bool { return e.Transient }

var transient = map[codes.Code]bool{
	codes.Canceled: true, codes.Unknown: true, codes.DeadlineExceeded: true, codes.ResourceExhausted: true,
	codes.Aborted: true, codes.Internal: true, codes.Unavailable: true,
}

// Decrypt unwraps ciphertext with the CryptoKey keyRef, for binding.
func (s *Service) Decrypt(ctx context.Context, keyRef string, ciphertext []byte, binding string) ([]byte, error) {
	out, err := s.client.Decrypt(ctx, &kmspb.DecryptRequest{
		Name:                        keyRef,
		Ciphertext:                  ciphertext,
		AdditionalAuthenticatedData: []byte(binding),
	})
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return nil, &Error{Message: err.Error()}
		}
		if code, ok := status.FromError(err); ok {
			return nil, &Error{Message: err.Error(), Transient: transient[code.Code()]}
		}
		return nil, &Error{Message: err.Error(), Transient: true}
	}
	if len(out.GetPlaintext()) == 0 {
		return nil, &Error{Message: "Cloud KMS returned no plaintext"}
	}
	return out.GetPlaintext(), nil
}
