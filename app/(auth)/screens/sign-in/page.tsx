import Link from "next/link";

import { PreviewMarker } from "../../../_components/preview-marker";
import { SignInForm } from "../../../_components/sign-in-form";

export default function SignInPage() {
  return (
    <>
      <div className="mx-auto flex w-full flex-col justify-center space-y-8 sm:w-[350px]">
        <div className="flex justify-center">
          <PreviewMarker />
        </div>
        <div className="space-y-2 text-center">
          <h1 className="text-3xl font-medium">Sign in to your account</h1>
          <p className="text-muted-foreground text-sm">Enter your details to sign in.</p>
        </div>
        <SignInForm />
      </div>

      <div className="absolute top-5 flex w-full justify-end px-10">
        <div className="text-muted-foreground text-sm">
          <Link prefetch={false} className="text-foreground underline underline-offset-4" href="/screens">
            All platform screens
          </Link>
        </div>
      </div>
    </>
  );
}
