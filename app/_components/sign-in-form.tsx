"use client";

import { useState } from "react";

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  Field,
  FieldContent,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
} from "@avrik-ai/core-platform/ui";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

const formSchema = z.object({
  email: z.email({ message: "Enter a valid email address." }),
  password: z.string().min(1, { message: "Enter your password." }),
  remember: z.boolean().optional(),
});

/**
 * Ported from the upstream template's login form. This is a preview: it authenticates nothing, stores nothing and
 * sends nothing. Unlike the template's form, it never displays the submitted values (FR-032).
 */
export function SignInForm() {
  const [submitted, setSubmitted] = useState(false);
  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: { email: "", password: "", remember: false },
  });

  const onSubmit = () => {
    form.resetField("password");
    setSubmitted(true);
  };

  return (
    <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-4">
      {submitted && (
        <Alert data-testid="sign-in-notice">
          <AlertTitle>Preview only</AlertTitle>
          <AlertDescription>Nothing was submitted. Real sign-in arrives with feature 003.</AlertDescription>
        </Alert>
      )}
      <FieldGroup className="gap-4">
        <Controller
          control={form.control}
          name="email"
          render={({ field, fieldState }) => (
            <Field className="gap-1.5" data-invalid={fieldState.invalid}>
              <FieldLabel htmlFor="sign-in-email">Email address</FieldLabel>
              <Input
                {...field}
                id="sign-in-email"
                type="email"
                placeholder="name@example.com"
                autoComplete="off"
                aria-invalid={fieldState.invalid}
              />
              {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
            </Field>
          )}
        />
        <Controller
          control={form.control}
          name="password"
          render={({ field, fieldState }) => (
            <Field className="gap-1.5" data-invalid={fieldState.invalid}>
              <FieldLabel htmlFor="sign-in-password">Password</FieldLabel>
              <Input
                {...field}
                id="sign-in-password"
                type="password"
                autoComplete="off"
                aria-invalid={fieldState.invalid}
              />
              {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
            </Field>
          )}
        />
        <Controller
          control={form.control}
          name="remember"
          render={({ field }) => (
            <Field orientation="horizontal" className="gap-2">
              <Checkbox id="sign-in-remember" checked={Boolean(field.value)} onCheckedChange={field.onChange} />
              <FieldContent>
                <FieldLabel htmlFor="sign-in-remember" className="font-normal">
                  Remember me for 30 days
                </FieldLabel>
              </FieldContent>
            </Field>
          )}
        />
      </FieldGroup>
      <Button type="submit" className="w-full">
        Sign in
      </Button>
    </form>
  );
}
