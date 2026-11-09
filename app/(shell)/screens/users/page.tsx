import { Suspense } from "react";

import { Users } from "./_components/users";

export default function UsersPage() {
  return (
    <Suspense>
      <Users />
    </Suspense>
  );
}
