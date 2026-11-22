import { Button } from "@avrik-ai/core-platform/ui";

/** Used by assert-package.ts: a page importing one component must not pull in unrelated ones. */
export default function OnlyButtonPage() {
  return <Button>Only a button</Button>;
}
