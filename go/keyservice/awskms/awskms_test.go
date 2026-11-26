package awskms

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"os"
	"testing"

	"github.com/aws/aws-sdk-go-v2/service/kms"
	"github.com/aws/smithy-go"
	smithyhttp "github.com/aws/smithy-go/transport/http"
)

type fakeKMS struct {
	input  *kms.DecryptInput
	region string
	err    error
}

func (f *fakeKMS) Decrypt(_ context.Context, in *kms.DecryptInput, optFns ...func(*kms.Options)) (*kms.DecryptOutput, error) {
	f.input = in
	var options kms.Options
	for _, fn := range optFns {
		fn(&options)
	}
	f.region = options.Region
	if f.err != nil {
		return nil, f.err
	}
	return &kms.DecryptOutput{Plaintext: []byte{1, 2, 3}}, nil
}

func TestDecryptSendsTheBindingAsTheEncryptionContext(t *testing.T) {
	fake := &fakeKMS{}
	service := NewFromClient(fake)
	plain, err := service.Decrypt(context.Background(), "arn:aws:kms:eu-west-1:1:key/k", []byte{9}, "backend:b:signing")
	if err != nil || len(plain) != 3 {
		t.Fatalf("got %v, %v", plain, err)
	}
	if *fake.input.KeyId != "arn:aws:kms:eu-west-1:1:key/k" || fake.input.EncryptionContext["core-platform"] != "backend:b:signing" {
		t.Fatalf("sent %+v", fake.input)
	}
	if fake.region != "eu-west-1" {
		t.Fatalf("region %q, want the ARN's", fake.region)
	}
	if service.ID() != "aws-kms" {
		t.Fatal(service.ID())
	}
}

func TestFailuresAreRetriedOnlyWhenTransient(t *testing.T) {
	cases := []struct {
		err       error
		transient bool
	}{
		{&smithy.GenericAPIError{Code: "AccessDeniedException"}, false},
		{&smithy.GenericAPIError{Code: "InvalidCiphertextException"}, false},
		{&smithy.GenericAPIError{Code: "ThrottlingException"}, true},
		{&smithyhttp.ResponseError{Response: &smithyhttp.Response{Response: &http.Response{StatusCode: 503}}, Err: errors.New("x")}, true},
		{&smithyhttp.ResponseError{Response: &smithyhttp.Response{Response: &http.Response{StatusCode: 400}}, Err: errors.New("x")}, false},
		{errors.New("dial tcp: connection refused"), true},
	}
	for _, c := range cases {
		_, err := NewFromClient(&fakeKMS{err: c.err}).Decrypt(context.Background(), "k", []byte{1}, "b")
		var e *Error
		if !errors.As(err, &e) || e.Temporary() != c.transient {
			t.Errorf("%v: got %v", c.err, err)
		}
	}
}

// TestAgainstALocalKMS runs only when the console's database test sets CORE_PLATFORM_TEST_KMS_*, with a value it
// wrapped through a local KMS server; it checks this module unwraps what the console wrapped.
func TestAgainstALocalKMS(t *testing.T) {
	keyRef := os.Getenv("CORE_PLATFORM_TEST_KMS_KEY")
	if keyRef == "" {
		t.Skip("no local KMS server")
	}
	ciphertext, _ := base64.RawURLEncoding.DecodeString(os.Getenv("CORE_PLATFORM_TEST_KMS_CIPHERTEXT"))
	want, _ := base64.RawURLEncoding.DecodeString(os.Getenv("CORE_PLATFORM_TEST_KMS_PLAINTEXT"))
	service, err := New(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	got, err := service.Decrypt(context.Background(), keyRef, ciphertext, os.Getenv("CORE_PLATFORM_TEST_KMS_BINDING"))
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("got %x, %v", got, err)
	}
	if _, err := service.Decrypt(context.Background(), keyRef, ciphertext, "another:binding"); err == nil {
		t.Fatal("decrypted with another binding")
	}
}
