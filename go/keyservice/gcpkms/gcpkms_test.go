package gcpkms

import (
	"context"
	"errors"
	"testing"

	"cloud.google.com/go/kms/apiv1/kmspb"
	"github.com/googleapis/gax-go/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type fakeKMS struct {
	req *kmspb.DecryptRequest
	err error
}

func (f *fakeKMS) Decrypt(_ context.Context, req *kmspb.DecryptRequest, _ ...gax.CallOption) (*kmspb.DecryptResponse, error) {
	f.req = req
	if f.err != nil {
		return nil, f.err
	}
	return &kmspb.DecryptResponse{Plaintext: []byte{1, 2, 3}}, nil
}

func TestDecryptSendsTheBindingAsAdditionalData(t *testing.T) {
	fake := &fakeKMS{}
	name := "projects/p/locations/global/keyRings/r/cryptoKeys/k"
	plain, err := NewFromClient(fake).Decrypt(context.Background(), name, []byte{9}, "backend:b:bundle:1")
	if err != nil || len(plain) != 3 {
		t.Fatalf("got %v, %v", plain, err)
	}
	if fake.req.GetName() != name || string(fake.req.GetAdditionalAuthenticatedData()) != "backend:b:bundle:1" {
		t.Fatalf("sent %+v", fake.req)
	}
}

func TestFailuresAreRetriedOnlyWhenTransient(t *testing.T) {
	for code, want := range map[codes.Code]bool{
		codes.Unavailable: true, codes.DeadlineExceeded: true, codes.PermissionDenied: false, codes.InvalidArgument: false,
	} {
		_, err := NewFromClient(&fakeKMS{err: status.Error(code, "x")}).Decrypt(context.Background(), "k", []byte{1}, "b")
		var e *Error
		if !errors.As(err, &e) || e.Temporary() != want {
			t.Errorf("%v: got %v", code, err)
		}
	}
}
