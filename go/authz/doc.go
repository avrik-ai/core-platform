// Package authz decides authorization requests in Go services with the same Cedar policies the core-platform console
// uses (specs/004-authorization). It fetches each org's bundle from the console every 30 seconds, never per request,
// evaluates with cedar-go, and spools every decision durably before returning it, sending records to the console in
// batches.
package authz
