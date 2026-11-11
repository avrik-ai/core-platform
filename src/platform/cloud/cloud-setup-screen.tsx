"use client";

import { type FormEvent, useEffect, useState } from "react";

/**
 * Admin › Cloud Settings › Connection setup (006 US5; FR-022, FR-023): the default region for new connections, which
 * modules' permissions new templates include, and what the template grants in plain language. Modeled on the
 * template's settings page. Managers only; the server refuses everyone else.
 */
import { DownloadIcon } from "lucide-react";

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Label,
} from "../../ui/index";
import { useLoad } from "../authz/api";
import { messagesOf, useDirectoryApi } from "../directory/api";
import { LoadError, Loading, Nothing, Problems } from "../directory/parts";
import { type CloudSetup, REGION_PATTERN } from "./types";

export type CloudSetupScreenProps = {
  /** Default "/api/core-platform/v1". */
  apiBase?: string;
  /** Where CloudAccountsScreen is mounted. Default "/admin/cloud/accounts". */
  accountsHref?: string;
};

export function CloudSetupScreen(props: CloudSetupScreenProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const setup = useLoad(() => api<CloudSetup>("/cloud/setup"), []);
  const [region, setRegion] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!setup.data) return;
    setRegion(setup.data.defaultRegion ?? "");
    setChosen(setup.data.templateModules);
  }, [setup.data]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!setup.data) return;
    setProblems([]);
    setSaved(false);
    if (region.trim() && !REGION_PATTERN.test(region.trim())) {
      setProblems(["Use a region name, such as eu-west-1."]);
      return;
    }
    setPending(true);
    try {
      await api<CloudSetup>("/cloud/setup", {
        method: "PATCH",
        json: { base: setup.data.base, defaultRegion: region.trim() || null, templateModules: chosen },
      });
      setSaved(true);
      setup.reload();
    } catch (error) {
      setProblems(messagesOf(error));
    } finally {
      setPending(false);
    }
  }

  const blob = setup.data?.template
    ? `data:application/json;charset=utf-8,${encodeURIComponent(setup.data.template.body)}`
    : null;

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle className="text-xl leading-none">Connection setup</CardTitle>
        <CardDescription className="max-w-md leading-snug">
          What new cloud account connections start with. Existing accounts keep their own settings.{" "}
          <a className="underline underline-offset-4" href={props.accountsHref ?? "/admin/cloud/accounts"}>
            Cloud accounts
          </a>
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {setup.status === "loading" && !setup.data ? <Loading label="Loading connection setup" /> : null}
        {setup.status === "error" ? <LoadError message={setup.error ?? ""} onRetry={setup.reload} /> : null}
        {setup.data ? (
          <form onSubmit={save} className="flex max-w-2xl flex-col gap-6" noValidate>
            {setup.data.providers.length === 0 ? (
              <Nothing title="AWS isn't set up">
                This installation can't connect AWS accounts yet. Ask its operator to configure it.
              </Nothing>
            ) : null}
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="cloud-setup-region">Default region</FieldLabel>
                <Input
                  id="cloud-setup-region"
                  placeholder="eu-west-1"
                  value={region}
                  onChange={(event) => setRegion(event.target.value)}
                />
                <FieldDescription>New connections start with this region. Leave empty for none.</FieldDescription>
              </Field>
              <fieldset className="flex flex-col gap-3">
                <legend className="mb-1 text-sm font-medium">Permissions new templates include</legend>
                {setup.data.modules.length === 0 ? (
                  <p className="text-muted-foreground text-sm">No module in this console uses cloud accounts.</p>
                ) : null}
                {setup.data.modules.map((module) => (
                  <div key={module.id} className="flex items-start gap-2">
                    <Checkbox
                      id={`cloud-setup-module-${module.id}`}
                      checked={chosen.includes(module.id)}
                      onCheckedChange={(checked) =>
                        setChosen((current) =>
                          checked ? [...current, module.id] : current.filter((id) => id !== module.id),
                        )
                      }
                    />
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`cloud-setup-module-${module.id}`} className="flex items-center gap-2">
                        {module.label}
                        {module.entitled ? null : <Badge variant="outline">Not licensed</Badge>}
                      </Label>
                      <ul className="text-muted-foreground flex flex-col gap-0.5 text-xs">
                        {module.permissions.map((permission) => (
                          <li key={permission.label}>
                            {permission.label}: {permission.description}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                ))}
              </fieldset>
            </FieldGroup>
            <Problems title="Connection setup wasn't saved" items={problems} />
            {saved ? (
              <p role="status" className="text-sm">
                Saved. New connections use these settings.
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={pending}>
                Save
              </Button>
              {blob && setup.data.template ? (
                <Button type="button" variant="outline" asChild>
                  <a href={blob} download={setup.data.template.fileName}>
                    <DownloadIcon data-icon="inline-start" />
                    Download the template
                  </a>
                </Button>
              ) : null}
            </div>
            <section aria-labelledby="cloud-setup-grants" className="flex flex-col gap-2">
              <h2 id="cloud-setup-grants" className="text-sm font-medium">
                What the saved template allows
              </h2>
              <ul className="flex flex-col gap-2 text-sm">
                {setup.data.grants.map((grant) => (
                  <li key={grant.label} className="flex flex-col">
                    <span>{grant.label}</span>
                    <span className="text-muted-foreground text-xs">{grant.description}</span>
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground text-xs">
                Each connection's own external ID is a parameter, so you can roll this template out to many AWS accounts
                with your own tools, giving each connection's ID to its account.
              </p>
            </section>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}
