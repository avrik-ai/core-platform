/**
 * Loads slowly on purpose. A module streams its slow parts inside the shell with its own Suspense boundary: the console
 * has no segment loading.tsx, so not-found and denials can still answer 404 (research R6).
 */
import { Suspense } from "react";

async function SlowPart() {
  await new Promise((done) => setTimeout(done, 3000));
  return <p data-testid="slow-done">Loaded slowly.</p>;
}

export default async function Slow() {
  return (
    <Suspense
      fallback={
        <p role="status" data-testid="slow-loading">
          Loading…
        </p>
      }
    >
      <SlowPart />
    </Suspense>
  );
}
