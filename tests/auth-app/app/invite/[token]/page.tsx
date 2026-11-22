import { InvitationScreen } from "@avrik-ai/core-platform/platform";

export const dynamic = "force-dynamic";

/** The invitation link's page: public until accepted (005 contracts/screens-cli.md). */
export default async function InvitationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-center gap-4 p-6">
      <InvitationScreen token={token} paths={{ home: "/" }} />
    </main>
  );
}
