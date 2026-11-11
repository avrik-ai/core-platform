package cloudaccess

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// ErrNotFound is the platform's answer to any refusal: the account isn't available to this caller, for this action,
// in this App, or doesn't exist.
var ErrNotFound = errors.New("cloudaccess: not found")

// UnavailableError means the platform authorized the request, but the provider refused the role or couldn't be
// reached. The account's admins see the reason.
type UnavailableError struct{ Message string }

func (e *UnavailableError) Error() string { return "cloudaccess: account unavailable: " + e.Message }

// APIError is any other refusal, in the platform's error shape `{ "error": "<code>", "message": "..." }`, such as
// `unauthenticated` for a revoked key, or `rate_limited` with RetryAfter in seconds.
type APIError struct {
	Status     int
	Code       string
	Message    string
	RetryAfter int
}

func (e *APIError) Error() string {
	if e.Code == "" {
		return fmt.Sprintf("cloudaccess: the platform answered %d", e.Status)
	}
	return fmt.Sprintf("cloudaccess: the platform answered %d %s: %s", e.Status, e.Code, e.Message)
}

// errorBody is the platform's one error shape (feature 008, research R9).
type errorBody struct {
	Error      string `json:"error"`
	Message    string `json:"message"`
	RetryAfter int    `json:"retryAfter"`
}

// Request names the account, the App the work is in, and the module action that uses the account.
type Request struct {
	AccountID string
	AppID     string
	Action    string
	// Regions limits the access; empty uses the account's default region or allowed regions.
	Regions []string
	// DurationSeconds is 900 to 3600; zero uses the platform's default.
	DurationSeconds int
}

// TemporaryAccess is short-lived access to one AWS account. Never store or log it.
type TemporaryAccess struct {
	AccountID         string
	ProviderAccountID string
	Regions           []string
	ExpiresAt         time.Time
	AccessKeyID       string
	SecretAccessKey   string
	SessionToken      string
}

// Client calls the platform's access route and keeps access for reuse.
type Client struct {
	// BaseURL is the console's API root, such as "https://console.example.com/api/core-platform/v1".
	BaseURL string
	// Token returns the bearer token for each call.
	Token func(ctx context.Context) (string, error)
	// HTTP is the client used for calls; http.DefaultClient when nil.
	HTTP *http.Client
	// Now is the clock; time.Now when nil.
	Now func() time.Time

	mu       sync.Mutex
	cache    map[string]*TemporaryAccess
	inFlight map[string]*call
}

type call struct {
	done   chan struct{}
	access *TemporaryAccess
	err    error
}

// ReuseMargin is how long before expiry access is renewed.
const ReuseMargin = 5 * time.Minute

// New returns a client for a console's API root.
func New(baseURL string, token func(ctx context.Context) (string, error)) *Client {
	return &Client{BaseURL: strings.TrimRight(baseURL, "/"), Token: token}
}

func (c *Client) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

// Access returns temporary access for the request, reusing access from an earlier call while at least ReuseMargin
// remains. Concurrent calls for the same key share one request to the platform.
func (c *Client) Access(ctx context.Context, req Request) (*TemporaryAccess, error) {
	token, err := c.Token(ctx)
	if err != nil {
		return nil, fmt.Errorf("cloudaccess: token: %w", err)
	}
	key := cacheKey(token, req)
	c.mu.Lock()
	if c.cache == nil {
		c.cache = map[string]*TemporaryAccess{}
		c.inFlight = map[string]*call{}
	}
	if cached, ok := c.cache[key]; ok && cached.ExpiresAt.Sub(c.now()) >= ReuseMargin {
		c.mu.Unlock()
		return cached, nil
	}
	if pending, ok := c.inFlight[key]; ok {
		c.mu.Unlock()
		select {
		case <-pending.done:
			return pending.access, pending.err
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	pending := &call{done: make(chan struct{})}
	c.inFlight[key] = pending
	c.mu.Unlock()

	pending.access, pending.err = c.fetch(ctx, token, req)
	c.mu.Lock()
	delete(c.inFlight, key)
	if pending.err == nil {
		c.cache[key] = pending.access
	} else {
		delete(c.cache, key)
	}
	c.mu.Unlock()
	close(pending.done)
	return pending.access, pending.err
}

// cacheKey keeps access apart per caller (by a hash of the token, never the token itself), account, App, action and
// regions.
func cacheKey(token string, req Request) string {
	sum := sha256.Sum256([]byte(token))
	return strings.Join([]string{
		hex.EncodeToString(sum[:8]), req.AccountID, req.AppID, req.Action, strings.Join(req.Regions, ","),
	}, "|")
}

type accessBody struct {
	AccountID         string   `json:"accountId"`
	ProviderAccountID string   `json:"providerAccountId"`
	Regions           []string `json:"regions"`
	ExpiresAt         string   `json:"expiresAt"`
	AWS               struct {
		AccessKeyID     string `json:"accessKeyId"`
		SecretAccessKey string `json:"secretAccessKey"`
		SessionToken    string `json:"sessionToken"`
	} `json:"aws"`
}

func (c *Client) fetch(ctx context.Context, token string, req Request) (*TemporaryAccess, error) {
	payload := map[string]any{"action": req.Action, "appId": req.AppID}
	if len(req.Regions) > 0 {
		payload["regions"] = req.Regions
	}
	if req.DurationSeconds > 0 {
		payload["durationSeconds"] = req.DurationSeconds
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	target := c.BaseURL + "/cloud/accounts/" + url.PathEscape(req.AccountID) + "/access?app=" + url.QueryEscape(req.AppID)
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("authorization", "Bearer "+token)
	httpReq.Header.Set("content-type", "application/json")
	client := c.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("cloudaccess: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("cloudaccess: reading the answer: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		var problem errorBody
		_ = json.Unmarshal(raw, &problem)
		switch {
		case resp.StatusCode == http.StatusNotFound:
			return nil, ErrNotFound
		case resp.StatusCode == http.StatusServiceUnavailable:
			return nil, &UnavailableError{Message: problem.Message}
		default:
			return nil, &APIError{
				Status:     resp.StatusCode,
				Code:       problem.Error,
				Message:    problem.Message,
				RetryAfter: problem.RetryAfter,
			}
		}
	}
	var parsed accessBody
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, fmt.Errorf("cloudaccess: reading the answer: %w", err)
	}
	expires, err := time.Parse(time.RFC3339Nano, parsed.ExpiresAt)
	if err != nil {
		return nil, fmt.Errorf("cloudaccess: reading the expiry: %w", err)
	}
	return &TemporaryAccess{
		AccountID:         parsed.AccountID,
		ProviderAccountID: parsed.ProviderAccountID,
		Regions:           parsed.Regions,
		ExpiresAt:         expires,
		AccessKeyID:       parsed.AWS.AccessKeyID,
		SecretAccessKey:   parsed.AWS.SecretAccessKey,
		SessionToken:      parsed.AWS.SessionToken,
	}, nil
}
