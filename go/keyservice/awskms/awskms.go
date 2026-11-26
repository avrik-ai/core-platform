// Package awskms lets a core-platform backend unwrap its secrets with AWS KMS. It satisfies trust.KeyService
// (github.com/avrik-ai/core-platform/go/trust) without importing it:
//
//	service, err := awskms.New(ctx)
//	secrets, err := trust.EnvSecretsWith(ctx, service)
//
// The binding is the encryption context {"core-platform": <binding>}, so IAM policies can limit a role to its own
// bindings with the condition key kms:EncryptionContext:core-platform. Credentials and endpoints come from the SDK's
// default chain, including AWS_ENDPOINT_URL_KMS. The region is the key ARN's, or the SDK's default otherwise.
package awskms

import (
	"context"
	"errors"
	"regexp"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/kms"
	"github.com/aws/smithy-go"
	smithyhttp "github.com/aws/smithy-go/transport/http"
)

// API is the part of the KMS client this uses, so tests can pass a fake.
type API interface {
	Decrypt(ctx context.Context, params *kms.DecryptInput, optFns ...func(*kms.Options)) (*kms.DecryptOutput, error)
}

// Service unwraps with AWS KMS.
type Service struct{ client API }

// New loads the SDK's default configuration.
func New(ctx context.Context, optFns ...func(*config.LoadOptions) error) (*Service, error) {
	cfg, err := config.LoadDefaultConfig(ctx, optFns...)
	if err != nil {
		return nil, err
	}
	return &Service{client: kms.NewFromConfig(cfg)}, nil
}

// NewFromClient uses a KMS client the caller configured.
func NewFromClient(client API) *Service { return &Service{client: client} }

// ID is the key service's name in wrapped values.
func (s *Service) ID() string { return "aws-kms" }

// Error is a KMS failure. Temporary ones are retried at startup.
type Error struct {
	Message   string
	Transient bool
}

func (e *Error) Error() string   { return e.Message }
func (e *Error) Temporary() bool { return e.Transient }

var permanent = map[string]bool{
	"AccessDeniedException": true, "DisabledException": true, "IncorrectKeyException": true,
	"InvalidCiphertextException": true, "InvalidKeyUsageException": true, "KMSInvalidStateException": true,
	"NotFoundException": true, "UnrecognizedClientException": true, "ValidationException": true,
}

// transient are KMS's own temporary errors, some of which it answers with HTTP 400.
var transient = map[string]bool{
	"ThrottlingException": true, "KMSInternalException": true, "DependencyTimeoutException": true,
	"KeyUnavailableException": true, "LimitExceededException": true,
}

var arnRegion = regexp.MustCompile(`^arn:aws[a-z-]*:kms:([a-z0-9-]+):`)

// Decrypt unwraps ciphertext with the key keyRef, for binding.
func (s *Service) Decrypt(ctx context.Context, keyRef string, ciphertext []byte, binding string) ([]byte, error) {
	var opts []func(*kms.Options)
	if match := arnRegion.FindStringSubmatch(keyRef); match != nil {
		region := match[1]
		opts = append(opts, func(o *kms.Options) { o.Region = region })
	}
	out, err := s.client.Decrypt(ctx, &kms.DecryptInput{
		KeyId:             aws.String(keyRef),
		CiphertextBlob:    ciphertext,
		EncryptionContext: map[string]string{"core-platform": binding},
	}, opts...)
	if err != nil {
		return nil, classify(err)
	}
	if len(out.Plaintext) == 0 {
		return nil, &Error{Message: "KMS returned no plaintext"}
	}
	return out.Plaintext, nil
}

func classify(err error) error {
	var api smithy.APIError
	if errors.As(err, &api) && (permanent[api.ErrorCode()] || transient[api.ErrorCode()]) {
		return &Error{Message: api.ErrorCode() + ": " + api.ErrorMessage(), Transient: transient[api.ErrorCode()]}
	}
	var response *smithyhttp.ResponseError
	if errors.As(err, &response) {
		status := response.HTTPStatusCode()
		return &Error{Message: err.Error(), Transient: status == 408 || status == 429 || status >= 500}
	}
	// No answer at all: the network, a timeout, or the credentials chain, whose failures are worth a retry.
	return &Error{Message: err.Error(), Transient: !errors.Is(err, context.Canceled)}
}
