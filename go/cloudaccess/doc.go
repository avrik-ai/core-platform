// Package cloudaccess gets temporary access to a connected cloud account from the platform, for Go backends such as
// CloudOps's and Compliance's (specs/006-cloud-accounts/contracts/http.md, research R10).
//
// A backend calls the platform's access route with a bearer token: a service account's API key, a service token, or
// the token of the person it acts for. The platform authorizes the module action on the account in the App, checks
// that the account is available there, and returns short-lived AWS credentials. The client reuses them until 5 minutes
// before they expire, so it doesn't call the platform for every request. A refusal is ErrNotFound, whatever the
// reason, as the platform answers (constitution Principle II).
//
// The package uses only the standard library. To use the credentials with the AWS SDK for Go, wrap them in a
// credentials provider:
//
//	creds := aws.Credentials{
//		AccessKeyID:     access.AccessKeyID,
//		SecretAccessKey: access.SecretAccessKey,
//		SessionToken:    access.SessionToken,
//		CanExpire:       true,
//		Expires:         access.ExpiresAt,
//	}
package cloudaccess
