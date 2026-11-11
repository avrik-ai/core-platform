import type { LandingPageProps } from "@avrik/core-platform/server";

export default async function Landing({ context }: LandingPageProps) {
  return <p>Welcome to {context.app.name}</p>;
}
