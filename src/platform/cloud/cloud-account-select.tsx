"use client";

/**
 * A picker for products (006 FR-013a): the cloud accounts available in the current App that the person may use for
 * one of the module's actions, with only what choosing needs. Accounts that can't be used right now are disabled.
 */
import { Field, FieldDescription, NativeSelect, NativeSelectOption } from "../../ui/index";
import { useLoad } from "../authz/api";
import { query, useDirectoryApi } from "../directory/api";

type UsableAccount = {
  id: string;
  name: string;
  provider: "aws";
  providerAccountId: string;
  defaultRegion: string | null;
  allowedRegions: string[];
  usable: boolean;
  simulated: boolean;
};

export type CloudAccountSelectProps = {
  /** Default "/api/core-platform/v1". */
  apiBase?: string;
  /** A module action on the module's cloud account type, such as "cloudops:cloudaccount:deploy". */
  action: string;
  /** The current App. */
  appId: string;
  value: string | null;
  onChange: (accountId: string | null) => void;
  /** Only accounts whose allowed regions include this one. */
  region?: string | undefined;
  disabled?: boolean | undefined;
  id?: string | undefined;
  "aria-label"?: string | undefined;
};

export function CloudAccountSelect(props: CloudAccountSelectProps) {
  const api = useDirectoryApi(props.apiBase);
  const accounts = useLoad(
    () =>
      api<{ items: UsableAccount[] }>(`/cloud/usable${query({ action: props.action, app: props.appId })}`).then(
        (body) => body.items,
      ),
    [props.action, props.appId],
  );
  const shown = (accounts.data ?? []).filter(
    (account) => !props.region || account.allowedRegions.length === 0 || account.allowedRegions.includes(props.region),
  );
  const empty = accounts.status === "ready" && shown.length === 0;
  return (
    <Field>
      <NativeSelect
        id={props.id}
        aria-label={props["aria-label"] ?? "Cloud account"}
        value={props.value ?? ""}
        disabled={props.disabled === true || accounts.status !== "ready" || empty}
        onChange={(event) => props.onChange(event.target.value || null)}
      >
        <NativeSelectOption value="">
          {accounts.status === "loading"
            ? "Loading cloud accounts…"
            : empty
              ? "No accounts available"
              : "Choose an account"}
        </NativeSelectOption>
        {shown.map((account) => (
          <NativeSelectOption key={account.id} value={account.id} disabled={!account.usable}>
            {account.name} ({account.provider.toUpperCase()} {account.providerAccountId})
            {account.usable ? "" : " — not working right now"}
            {account.simulated ? " — simulated" : ""}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {empty ? <FieldDescription>No cloud accounts are available in this App.</FieldDescription> : null}
      {accounts.status === "error" ? <FieldDescription>Cloud accounts couldn't be loaded.</FieldDescription> : null}
    </Field>
  );
}
