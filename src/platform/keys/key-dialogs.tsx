"use client";

import { type FormEvent, useState } from "react";

/** The Keys tab's dialogs (008 US1): creating a key, rotating one with an overlap, and revoking one. */
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Label,
  NativeSelect,
  NativeSelectOption,
  RadioGroup,
  RadioGroupItem,
} from "../../ui/index";
import { useDirectoryApi } from "../directory/api";
import { Problems } from "../directory/parts";
import { refusalOf } from "./parts";
import {
  type AppOption,
  type CreatedKey,
  DEFAULT_KEY_DAYS,
  DEFAULT_OVERLAP,
  KEY_LIFETIMES,
  KEY_OVERLAPS,
  type KeyOverlap,
  type ServiceAccountDetails,
  type ServiceAccountKey,
} from "./types";

export function CreateKeyDialog(props: {
  account: ServiceAccountDetails;
  apps: AppOption[];
  apiBase?: string | undefined;
  onCreated: (created: CreatedKey) => void;
  onClose: () => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const { account } = props;
  const [name, setName] = useState("");
  const [appId, setAppId] = useState(account.appId ?? "");
  const [days, setDays] = useState(String(DEFAULT_KEY_DAYS));
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  async function create(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setProblems([]);
    try {
      props.onCreated(
        await api<CreatedKey>(`/service-accounts/${account.id}/keys`, {
          json: { name: name.trim(), appId: appId || null, days: Number(days) },
        }),
      );
    } catch (error) {
      setProblems(refusalOf(error));
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New key for {account.name}</DialogTitle>
          <DialogDescription>
            The key acts as this service account, with its roles. You'll see it once, when it's created.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={create} className="flex flex-col gap-4" noValidate>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="key-name">Name</FieldLabel>
              <Input
                id="key-name"
                required
                maxLength={200}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <FieldDescription>Where it's used, such as "Nightly deploy".</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="key-app">Can reach</FieldLabel>
              {account.appId ? (
                <>
                  <Input id="key-app" readOnly value={`Only App ${account.appName ?? ""}`} />
                  <FieldDescription>This service account belongs to this App, so its keys do too.</FieldDescription>
                </>
              ) : (
                <NativeSelect id="key-app" value={appId} onChange={(event) => setAppId(event.target.value)}>
                  <NativeSelectOption value="">Whole org</NativeSelectOption>
                  {props.apps.map((app) => (
                    <NativeSelectOption key={app.id} value={app.id}>{`Only App ${app.name}`}</NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="key-days">Expires in</FieldLabel>
              <NativeSelect id="key-days" value={days} onChange={(event) => setDays(event.target.value)}>
                {KEY_LIFETIMES.map((lifetime) => (
                  <NativeSelectOption key={lifetime.days} value={String(lifetime.days)}>
                    {lifetime.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldDescription>The people who manage it get an email a week before it expires.</FieldDescription>
            </Field>
          </FieldGroup>
          <Problems title="The key wasn't created" items={problems} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !name.trim()}>
              Create key
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RotateKeyDialog(props: {
  account: ServiceAccountDetails;
  keyRow: ServiceAccountKey;
  apiBase?: string | undefined;
  onRotated: (created: CreatedKey) => void;
  onClose: () => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const [overlap, setOverlap] = useState<KeyOverlap>(DEFAULT_OVERLAP);
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  async function rotate(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setProblems([]);
    try {
      props.onRotated(
        await api<CreatedKey>(`/service-accounts/${props.account.id}/keys/${props.keyRow.id}/rotate`, {
          json: { overlap },
        }),
      );
    } catch (error) {
      setProblems(refusalOf(error));
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rotate {props.keyRow.name}?</DialogTitle>
          <DialogDescription>
            You get a new key with the same name, reach and lifetime. The old key can keep working for a while, so you
            can switch over without downtime.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={rotate} className="flex flex-col gap-4" noValidate>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Keep the old key working for</legend>
            <RadioGroup value={overlap} onValueChange={(value) => setOverlap(value as KeyOverlap)}>
              {KEY_OVERLAPS.map((choice) => (
                <div key={choice.value} className="flex items-start gap-2">
                  <RadioGroupItem id={`overlap-${choice.value}`} value={choice.value} className="mt-0.5" />
                  <Label htmlFor={`overlap-${choice.value}`} className="flex flex-col items-start gap-0.5">
                    <span>{choice.label}</span>
                    <span className="text-muted-foreground text-xs font-normal">{choice.detail}</span>
                  </Label>
                </div>
              ))}
            </RadioGroup>
          </fieldset>
          <Problems title="The key wasn't rotated" items={problems} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              Rotate key
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RevokeKeyDialog(props: {
  account: ServiceAccountDetails;
  keyRow: ServiceAccountKey;
  apiBase?: string | undefined;
  onRevoked: () => void;
  onClose: () => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  async function revoke() {
    setPending(true);
    setProblems([]);
    try {
      await api(`/service-accounts/${props.account.id}/keys/${props.keyRow.id}`, { method: "DELETE" });
      props.onRevoked();
    } catch (error) {
      setProblems(refusalOf(error));
      setPending(false);
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && props.onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke {props.keyRow.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Requests with the key starting {props.keyRow.prefix} are refused from the next one. This can't be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Problems title="The key wasn't revoked" items={problems} />
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button onClick={() => void revoke()} disabled={pending}>
            Revoke key
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
