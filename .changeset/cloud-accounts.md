---
"@avrik-ai/core-platform": minor
---

Add cloud accounts to `@avrik-ai/core-platform/server` and their screens to `@avrik-ai/core-platform/platform`.

- **Setting up**: `createCorePlatformCloud(directory, { providers })` registers the `/cloud` routes on
  `auth.apiHandler`; create it in the same module as the authz and directory objects.
  - **Providers**: `awsProvider({ principalArn, templates? })` reaches customers' accounts with the installation's
    own AWS identity. `simulatedAwsProvider()` covers development and tests, and refuses production builds unless
    `CORE_PLATFORM_ALLOW_SIMULATED_CLOUD=1`.
  - **Optional peers**: `@aws-sdk/client-sts`, `-iam` and `-s3`, loaded on first use.
- **Connecting**: each connection gets its own external ID and a generated CloudFormation template creating one role.
  - The admin pastes the role ARN. The platform assumes the role, confirms the account and checks the role's
    permissions with IAM's policy simulator.
  - One-click quick-create links need `templates`, an S3 location.
  - No credential is stored.
- **Checking**: tests (at most 10 a minute), product uses, and `checkCloudAccounts(cloud)`, which products run daily
  from their scheduler, keep each account's status. Cloud admins get one email when an account fails and one when it
  recovers.
- **Using accounts**:
  - `cloudAccess(access, { accountId, action })` returns 15-minute AWS credentials (at most 1 hour) for a module action
    on an account available in the current App.
  - Allowed regions are enforced with a session policy, and `SourceIdentity` names the caller.
  - `usableCloudAccounts()` and `CloudAccountSelect` list accounts for pickers.
  - Every request is one audit record.
  - `go/cloudaccess` and `docs/examples/cloud_access.py` do the same from Go and Python backends.
- **Modules**: a module declares its own cloud account resource type and names it in `AppModule.cloud`, with the AWS
  permissions its role must grant.
- **Permissions**: managing cloud accounts needs `platform:cloudaccount:manage` for the whole org. The built-in App
  Admin role gains `platform:cloudaccount:read` for its Apps.
- **Screens**: `CloudAccountsScreen` (list, connect, details, test, edit, disconnect, reconnect), `CloudSetupScreen`
  and `CloudAccountSelect`.
- **Database**: `./db` adds `cloud_connections`, `cloud_account_apps` and `cloud_account_checks`, and new columns on
  `cloud_accounts` and `orgs`. All migrations are additive.
  - **Deprecation**: `cloud_accounts.app_id` is deprecated. Feature 006 writes NULL and reads `scope` and
    `cloud_account_apps`; the migration copied existing values there.
- **Docs**: `docs/cloud.md` covers setup, modules, scheduled checks and products' use.
