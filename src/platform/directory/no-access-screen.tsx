"use client";

/**
 * "No access yet" (005 FR-025a, research R11): what a member with no roles sees, naming who can give them access,
 * instead of an empty console. New members get no default roles (constitution Principles II and III).
 */
import type { ReactNode } from "react";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../ui/index";

export type NoAccessScreenProps = {
  admins: { name: string; image: string | null }[];
  /** Where the person's own Settings are. */
  settingsHref?: string;
  /** Usually the OrgSwitcher. */
  children?: ReactNode;
};

export function NoAccessScreen(props: NoAccessScreenProps) {
  return (
    <Card className="mx-auto w-full max-w-lg">
      <CardHeader>
        <CardTitle className="text-xl">You don't have access yet</CardTitle>
        <CardDescription>
          You're a member of this organization, but no one has given you a role yet. Ask one of its admins for access.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {props.admins.length > 0 ? (
          <ul className="flex flex-col gap-2" aria-label="Admins who can give you access">
            {props.admins.map((admin) => (
              <li key={admin.name} className="flex items-center gap-2 text-sm">
                <Avatar className="size-6">
                  {admin.image ? <AvatarImage src={admin.image} alt="" /> : null}
                  <AvatarFallback className="text-[10px]">{admin.name.charAt(0).toUpperCase()}</AvatarFallback>
                </Avatar>
                {admin.name}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">Ask the person who invited you.</p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {props.children}
          {props.settingsHref ? (
            <a className="text-sm underline-offset-4 hover:underline" href={props.settingsHref}>
              Your settings
            </a>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
