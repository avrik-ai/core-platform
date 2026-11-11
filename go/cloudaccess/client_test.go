package cloudaccess

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func server(t *testing.T, handler func(w http.ResponseWriter, r *http.Request)) (*httptest.Server, *int32) {
	t.Helper()
	var calls int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		handler(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv, &calls
}

func grant(expires time.Time) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"provider":          "aws",
			"accountId":         "acct-1",
			"providerAccountId": "111111111111",
			"regions":           []string{"eu-west-1"},
			"expiresAt":         expires.UTC().Format(time.RFC3339Nano),
			"aws":               map[string]string{"accessKeyId": "AKID", "secretAccessKey": "SECRET", "sessionToken": "TOKEN"},
		})
	}
}

func token(value string) func(context.Context) (string, error) {
	return func(context.Context) (string, error) { return value, nil }
}

func TestSendsTheRequestAndReadsTheAnswer(t *testing.T) {
	expires := time.Now().Add(15 * time.Minute)
	var seen *http.Request
	var body map[string]any
	srv, _ := server(t, func(w http.ResponseWriter, r *http.Request) {
		seen = r
		_ = json.NewDecoder(r.Body).Decode(&body)
		grant(expires)(w, r)
	})
	client := New(srv.URL+"/api/core-platform/v1/", token("tok"))
	access, err := client.Access(context.Background(), Request{
		AccountID: "acct-1", AppID: "app-1", Action: "demo:cloudaccount:deploy", Regions: []string{"eu-west-1"}, DurationSeconds: 1800,
	})
	if err != nil {
		t.Fatal(err)
	}
	if seen.URL.Path != "/api/core-platform/v1/cloud/accounts/acct-1/access" || seen.URL.Query().Get("app") != "app-1" {
		t.Fatalf("unexpected URL %s", seen.URL)
	}
	if seen.Header.Get("authorization") != "Bearer tok" {
		t.Fatalf("missing bearer token")
	}
	if body["action"] != "demo:cloudaccount:deploy" || body["appId"] != "app-1" || body["durationSeconds"] != float64(1800) {
		t.Fatalf("unexpected body %v", body)
	}
	if access.AccessKeyID != "AKID" || access.SessionToken != "TOKEN" || access.ProviderAccountID != "111111111111" {
		t.Fatalf("unexpected access %+v", access)
	}
	if !access.ExpiresAt.Equal(expires.UTC().Round(0)) && access.ExpiresAt.Sub(expires).Abs() > time.Millisecond {
		t.Fatalf("unexpected expiry %v", access.ExpiresAt)
	}
}

func TestMapsRefusals(t *testing.T) {
	notFound, _ := server(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":"not_found","message":"Not found."}`))
	})
	_, err := New(notFound.URL, token("t")).Access(context.Background(), Request{AccountID: "a"})
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("want ErrNotFound, got %v", err)
	}
	unavailable, _ := server(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"error":"unavailable","message":"AWS refused access to this role."}`))
	})
	_, err = New(unavailable.URL, token("t")).Access(context.Background(), Request{AccountID: "a"})
	var problem *UnavailableError
	if !errors.As(err, &problem) || problem.Message != "AWS refused access to this role." {
		t.Fatalf("want UnavailableError, got %v", err)
	}
	limited, _ := server(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "12")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":"rate_limited","message":"Too many requests.","retryAfter":12}`))
	})
	_, err = New(limited.URL, token("t")).Access(context.Background(), Request{AccountID: "a"})
	var refused *APIError
	if !errors.As(err, &refused) || refused.Status != 429 || refused.Code != "rate_limited" || refused.RetryAfter != 12 {
		t.Fatalf("want a rate_limited APIError, got %v", err)
	}
	unauthenticated, _ := server(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"unauthenticated","message":"Sign in, or send a valid API key or token."}`))
	})
	_, err = New(unauthenticated.URL, token("t")).Access(context.Background(), Request{AccountID: "a"})
	if !errors.As(err, &refused) || refused.Code != "unauthenticated" || refused.Message == "" {
		t.Fatalf("want an unauthenticated APIError, got %v", err)
	}
}

func TestReusesAccessUntilFiveMinutesBeforeExpiry(t *testing.T) {
	expires := time.Now().Add(15 * time.Minute)
	srv, calls := server(t, grant(expires))
	now := time.Now()
	client := New(srv.URL, token("t"))
	client.Now = func() time.Time { return now }
	req := Request{AccountID: "acct-1", AppID: "app-1", Action: "demo:cloudaccount:deploy"}
	for range 3 {
		if _, err := client.Access(context.Background(), req); err != nil {
			t.Fatal(err)
		}
	}
	if atomic.LoadInt32(calls) != 1 {
		t.Fatalf("want 1 call, got %d", *calls)
	}
	// Another App, action, region set or caller is a separate entry.
	for _, other := range []Request{
		{AccountID: "acct-1", AppID: "app-2", Action: req.Action},
		{AccountID: "acct-1", AppID: "app-1", Action: "demo:other"},
		{AccountID: "acct-1", AppID: "app-1", Action: req.Action, Regions: []string{"eu-west-1"}},
	} {
		if _, err := client.Access(context.Background(), other); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := New(srv.URL, token("someone-else")).Access(context.Background(), req); err != nil {
		t.Fatal(err)
	}
	if atomic.LoadInt32(calls) != 5 {
		t.Fatalf("want 5 calls, got %d", *calls)
	}
	now = expires.Add(-4 * time.Minute)
	if _, err := client.Access(context.Background(), req); err != nil {
		t.Fatal(err)
	}
	if atomic.LoadInt32(calls) != 6 {
		t.Fatalf("want a renewal within 5 minutes of expiry, got %d calls", *calls)
	}
}

func TestConcurrentCallersShareOneRequest(t *testing.T) {
	release := make(chan struct{})
	srv, calls := server(t, func(w http.ResponseWriter, r *http.Request) {
		<-release
		grant(time.Now().Add(15*time.Minute))(w, r)
	})
	client := New(srv.URL, token("t"))
	req := Request{AccountID: "acct-1", AppID: "app-1", Action: "demo:cloudaccount:deploy"}
	var wg sync.WaitGroup
	errs := make(chan error, 10)
	for range 10 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := client.Access(context.Background(), req)
			errs <- err
		}()
	}
	time.Sleep(50 * time.Millisecond)
	close(release)
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if atomic.LoadInt32(calls) != 1 {
		t.Fatalf("want 1 call, got %d", *calls)
	}
}
