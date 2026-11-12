// Package licensing verifies Avrik license keys offline (feature 009, specs/009-licensing-paid-modules, research R1
// and R12). A license key is a compact JWS signed with Ed25519. Verify gives the same answer as the TypeScript
// verifyLicense for every case in testdata/fixtures.json, and never makes a network call.
package licensing
