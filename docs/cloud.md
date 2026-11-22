# Cloud accounts

How a product console connects customers' AWS accounts and lets its modules work in them without handling
credentials. It builds on [authorization](authz.md) and [orgs, users, teams and Apps](directory.md):

- **Managing**: connecting, testing, changing and disconnecting accounts needs `platform:cloudaccount:manage` for the
  whole org.
- **Viewing**: needs `platform:cloudaccount:read` for the org or for an App the account is available to. App Admins
  have it for their Apps.
- **Using**: each module action that uses accounts is checked on the account in the current App.

Every refusal is not found.

## 1. Setting up

An installation connects AWS accounts only when its operator gives it a provider. Until then, the screens say AWS
isn't set up, and starting a connection is refused (see "Without AWS" below).

**With `createConsole`**, pass the options as `cloud`. The console provides the screens' paths and serves them under
Admin › Cloud Settings ([console.md](console.md)). Without `cloud`, that group is hidden.

```ts
import { awsProvider, createConsole } from "@avrik-ai/core-platform/server";

export const cp = createConsole({
  // ...
  cloud: {
    providers: [awsProvider({ principalArn: process.env.CONSOLE_ROLE_ARN! })],
  },
});
```

`cp.cloud` is then the cloud object, or null without `cloud`.

**On its own**, create the cloud object in the same module as the authz and directory objects:

```ts
// lib/authz.ts
import "server-only";
import { awsProvider, createCorePlatformCloud } from "@avrik-ai/core-platform/server";

export const cloud = createCorePlatformCloud(directory, {
  providers: [
    awsProvider({
      // The IAM role (or user) this console runs as. Customers' roles trust it.
      principalArn: process.env.CONSOLE_ROLE_ARN!,
      // Optional: "aws" (default), "aws-us-gov" or "aws-cn". It must match principalArn.
      partition: "aws",
      // Optional: publish templates here for one-click links (section 3).
      templates: { bucket: "example-console-templates", region: "eu-west-1", prefix: "cloud/" },
    }),
  ],
  // Optional: temporary access lifetime, 900 to 3600 seconds (default 900).
  accessDuration: 900,
  // Optional: where CloudAccountsScreen is mounted, for links in emails. "{org}" is replaced with the org's slug.
  paths: { accounts: "/admin/cloud/accounts" },
});
```

`CONSOLE_ROLE_ARN` is an example. Name the variable however your deployment does.

**Dependencies**:

- **AWS SDK**: install `@aws-sdk/client-sts` and `@aws-sdk/client-iam`, and `@aws-sdk/client-s3` if you publish
  templates. They're optional peer dependencies, loaded on first use, so products without cloud accounts build without
  them. A missing one fails at first use with `awsProvider needs @aws-sdk/client-sts installed`.
- **Bundling**: add them to Next.js's `serverExternalPackages`.

**The installation's identity**:

- **Where it comes from**: the SDK's default credential chain. That's the Lambda function's role, the ECS task role,
  the EC2 instance profile, or a local profile in development.
- **`principalArn`**: names that role or user, not an assumed-role session ARN.
- **Permissions**:
  - It needs `sts:AssumeRole` on `arn:aws:iam::*:role/*`, or on the role names your customers use.
  - To publish templates, it also needs `s3:PutObject` and `s3:GetObject` on the bucket prefix.

No AWS secret is stored anywhere. Each connection's role only works for this identity, and only with the
connection's own external ID.

**Setup errors**: `createCorePlatformCloud` and `awsProvider` throw `CloudSetupError` at start when:

- `principalArn` isn't an IAM role or user ARN, or is in another partition than `partition`;
- `templates.bucket` is empty, or `templates.region` isn't a region name;
- `accessDuration` isn't a whole number of seconds from 900 to 3600;
- two providers have the same id.

**Without AWS**: with `providers: []`, the screens say AWS isn't set up. Starting a connection is refused: the API
answers 409 `provider_not_configured`, and server functions throw `CorePlatformAdminError` with code
`provider-not-configured` and the message "This installation isn't set up to connect AWS accounts. Ask its operator to
configure it". Configure a provider as above to fix it.

## 2. Modules

A module that uses cloud accounts does two things:

- **Its authorization declaration**: declares a resource type for its view of an account, with its actions on that
  type. The type must live in Apps.
- **Its App module declaration**: names that type, and lists the permissions a connected account's role must grant it.

```ts
export const deployAuthorization = defineModuleAuthorization({
  id: "deploy",
  version: "1.0.0",
  label: "Deploy",
  resourceTypes: {
    CloudAccount: { label: "Cloud account", description: "A cloud account this module deploys to.", tags: false },
    // ...
  },
  actions: {
    "deploy:cloudaccount:deploy": {
      label: "Deploy to cloud accounts",
      description: "Deploy stacks to an account available in the App.",
      resourceType: "CloudAccount",
      level: "write",
    },
  },
});

export const deployApp = defineAppModule({
  id: "deploy",
  label: "Deploy",
  description: "...",
  cloud: {
    resourceType: "CloudAccount",
    aws: {
      permissions: [
        {
          actions: ["cloudformation:CreateStack", "cloudformation:DescribeStacks"],
          // Optional: resource ARNs. "*" when absent.
          resources: ["*"],
          label: "Deploy CloudFormation stacks",
          description: "Create stacks and read their status.",
        },
      ],
    },
  },
});
```

- **Permissions**: each needs a label and at least one IAM action in `service:Action` form. Wildcards are allowed.
- **Grants**: the type is `deploy::CloudAccount`, so admins grant these actions with the permission builder like any
  module action. The grant can cover an App, the whole org, or one account by id.
- **What templates include**: the declared permissions go into new templates. Tests and daily checks report any the
  role is missing, by module.

## 3. Connecting an account

On the Cloud accounts screen, an admin connects an account in three steps:

1. **Details**:
   - a name;
   - optionally the expected AWS account number;
   - which Apps the account is for: the whole org, or chosen Apps;
   - a default region, and optional allowed regions.
2. **Set up in AWS**:
   - Each connection has its own external ID.
   - The admin deploys the generated CloudFormation template. It creates one role that trusts the console's identity
     only with that external ID, lets the console check the role's own permissions (`iam:SimulatePrincipalPolicy` on
     itself), and grants the chosen modules' permissions.
   - With `templates` configured, there's a one-click link that opens CloudFormation with the template and external ID
     filled in. CloudFormation reads templates only from S3, so without a bucket the admin downloads the template and
     uploads it in the AWS console.
3. **Paste the role**: the admin copies `RoleArn` from the stack's Outputs tab. The console then assumes the role,
   confirms the account it reached, and checks its permissions.

The template takes the external ID as a parameter. A customer rolling it out to many accounts with StackSets or their
own tools starts one connection per account and passes each its ID.

**When AWS refuses**: AWS gives the same answer when the role doesn't exist, doesn't trust the console's identity, or
requires a different external ID. The screen lists all three to check. The template sets all three correctly, so a
refusal usually means a role made by hand.

**Expiry**: a connection that isn't completed within 7 days expires. Restarting it issues a new external ID.

## 4. Status and scheduled checks

An account's status changes on:

- each test from the screen (at most 10 a minute);
- each scheduled check;
- each product use that AWS refuses.

**What changes the status**:

- **A refusal** moves the account to error and emails the org's cloud admins once.
- **Recovery** moves it back and emails once more.
- **AWS not answering** changes nothing.

Run the scheduled check daily from your scheduler. For example, a route your cron calls with a secret of your own:

```ts
// app/api/cron/cloud-checks/route.ts
import { checkCloudAccounts } from "@avrik-ai/core-platform/server";
import { cloud } from "@/lib/authz";

export async function POST(request: Request) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response(null, { status: 401 });
  }
  return Response.json(await checkCloudAccounts(cloud, { olderThanHours: 24, limit: 200 }));
}
```

- **Options**: `olderThanHours` (default 24) picks accounts not checked for that long, oldest first. `limit` (default
  100, at most 1000) caps one run, and `orgId` limits it to one org.
- **Result**: `{ checked, failed, recovered, unreachable }`.
- **Elsewhere**: call `checkCloudAccounts(cloud)` from a scheduled Lambda that imports the same module. With
  `createConsole`, pass `cp.cloud`.
- **Opening the accounts list** also checks up to 5 accounts not checked in a day, after it responds.

## 5. Using accounts from products

Module server code asks for temporary access for one of its actions, in the current App:

```ts
import { cloudAccess, getAccess } from "@avrik-ai/core-platform/server";

const access = await getAccess(authz, { appId });
const granted = await cloudAccess(access, {
  accountId,
  action: "deploy:cloudaccount:deploy",
  regions: ["eu-west-1"],
});
// granted.aws.{accessKeyId, secretAccessKey, sessionToken}, until granted.expiresAt
```

`durationSeconds` (900 to 3600) asks for a lifetime other than the installation's `accessDuration`.

**What the platform checks**, in order:

1. the module action on the account in the App, with Cedar;
2. that the account is connected or failing, available to the App, in a live org, and allowed in the regions.

**Outcomes**:

- **Any refusal** is not found.
- **AWS refusing or not answering after the checks pass** is `CloudUnavailableError`.
- **Every request** writes one audit record, without the credentials.

**What products get**:

- AWS credentials that last 15 minutes by default, at most 1 hour.
- `SourceIdentity` names the caller, so the customer's CloudTrail shows who in the console acted. The session name
  names the module.
- When the account or request limits regions, a session policy denies other regions, except AWS's global services.
- Repeat requests reuse the credentials from memory while at least 5 minutes remain. Authorization and availability
  are checked every time.

**Regions**: a request gets the regions it asks for, else the account's default region, else every allowed region.

**Pickers**: `usableCloudAccounts(access, { action })` lists what a picker needs. `CloudAccountSelect` from
`@avrik-ai/core-platform/platform` shows it.

**Backends in other languages**: call `POST /api/core-platform/v1/cloud/accounts/{id}/access?app={appId}` with
`{ "action" }` (and optionally `regions` and `durationSeconds`) and a bearer token: a service account's API key, a
service token, or the user's token ([api.md](api.md), [keys.md](keys.md)). Two clients are provided:

- **Go**: `github.com/avrik-ai/core-platform/go/cloudaccess` reuses access the same way.
- **Python**: `avrik_core_platform.cloudaccess` from the Python SDK ([python.md](python.md), section 6).

## 6. Disconnecting

Disconnecting stops new access on the next request and keeps the account's history.

**Access already handed out**: it stays valid until it expires (at most an hour). To end it at once, delete the role,
or its CloudFormation stack, in AWS.

**Reconnecting**: the same AWS account goes through setup again with a new external ID, on the same account record.

## 7. Screens

The screens come from `@avrik-ai/core-platform/platform`. `createConsole` serves the first two under Admin › Cloud
Settings, as Cloud accounts and Connection setup.

| Screen | Where | Who |
| --- | --- | --- |
| `CloudAccountsScreen` | Admin, such as `/admin/cloud/accounts` | Readers of cloud accounts; managers connect and change |
| `CloudSetupScreen` | Admin, such as `/admin/cloud/setup` | Managers: the default region and which modules new templates include |
| `CloudAccountSelect` | Product forms | Anyone who may use an account for the given action |

## 8. Development and tests

**`simulatedAwsProvider()`**: stands in for AWS, so every flow runs without it. The reference console in
[examples/console](../examples/console) uses it.

- **Role names decide the answer**:
  - `missing-*`, `untrusted-*` and `wrong-id-*` are refused, and `offline-*` can't be reached;
  - `partial-*` lacks the first permission each module declares;
  - `nocheck-*` refuses the permission check;
  - `region-off-*` has its default region turned off;
  - any other name connects.
- **Changing answers later**: its `simulator.setRole(roleArn, behavior)` does it, and `simulator.reset()` undoes it.
- **Production builds**: it refuses to start in them unless `CORE_PLATFORM_ALLOW_SIMULATED_CLOUD=1`, as the end-to-end
  tests and `docker compose` set.
- **Labels**: accounts it connects are labeled "Simulated".

**Tests** in this repository:

- `pnpm test:db tests/db/cloud` runs every function and route against real Postgres.
- `pnpm test:auth-e2e` runs the screens.
- No test calls AWS: the AWS adapter is tested through stub SDK clients.
