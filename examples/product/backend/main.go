// Command backend is the product's placeholder backend service (docs/products.md). It trusts no one by default:
// every /api/ request needs a short-lived token from the console, which it verifies with core-platform's go/auth
// package, against the installation's published keys and with no call to the platform per request.
//
// Environment:
//   - CORE_PLATFORM_BASE_URL: the console's public URL, the tokens' issuer and audience.
//   - CORE_PLATFORM_JWKS_URL: where to fetch the keys, when the console is reached at another address (in compose,
//     http://console:3000/api/core-platform/v1/auth/jwks).
//   - PORT: defaults to 8080.
//
// `backend -healthcheck` asks the running server's /healthz, for compose's health check.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/avrik-ai/core-platform/go/auth"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "check the running server's /healthz and exit")
	flag.Parse()
	port := envOr("PORT", "8080")
	if *healthcheck {
		os.Exit(check("http://127.0.0.1:" + port + "/healthz"))
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	verifier, err := connect(ctx, auth.VerifierOptions{
		Issuer:  os.Getenv("CORE_PLATFORM_BASE_URL"),
		JWKSURL: os.Getenv("CORE_PLATFORM_JWKS_URL"),
	})
	if err != nil {
		log.Fatal(err)
	}
	server := &http.Server{Addr: ":" + port, Handler: routes(verifier), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	log.Printf("backend: listening on :%s", port)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

// connect waits for the console's keys, since compose starts the backend as soon as the console is healthy.
func connect(ctx context.Context, options auth.VerifierOptions) (*auth.Verifier, error) {
	deadline := time.Now().Add(2 * time.Minute)
	for {
		verifier, err := auth.NewVerifier(ctx, options)
		if err == nil || time.Now().After(deadline) || ctx.Err() != nil {
			return verifier, err
		}
		log.Printf("backend: waiting for the console's keys: %v", err)
		time.Sleep(2 * time.Second)
	}
}

func routes(verifier *auth.Verifier) http.Handler {
	api := http.NewServeMux()
	// Who the token says is calling. A product's real handlers authorize too, with go/authz (docs/authz.md).
	api.HandleFunc("GET /api/whoami", func(w http.ResponseWriter, r *http.Request) {
		claims, _ := auth.ClaimsFromContext(r.Context())
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"subject":     claims.Subject,
			"subjectType": claims.SubjectType,
			"org":         claims.Org,
			"app":         claims.App,
			"modules":     claims.Modules,
			"via":         claims.Via,
			"expiresAt":   claims.ExpiresAt.UTC().Format(time.RFC3339),
		})
	})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = fmt.Fprintln(w, "ok")
	})
	mux.Handle("/api/", verifier.Middleware(api))
	return mux
}

func check(url string) int {
	client := http.Client{Timeout: 3 * time.Second}
	response, err := client.Get(url)
	if err != nil {
		return 1
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func envOr(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}
