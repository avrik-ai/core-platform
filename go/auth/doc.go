// Package auth verifies the short-lived tokens that core-platform issues, using the installation's published
// signing keys and no call to the platform per request (constitution: backend services; spec FR-028).
//
// Create one Verifier per installation with NewVerifier, then call Verify, or wrap handlers with Middleware.
package auth
