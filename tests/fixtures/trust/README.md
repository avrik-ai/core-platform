# Trust test fixtures

`test-key.ts` holds the installation key every test runs with (`CORE_PLATFORM_MASTER_KEY`). It's a fixed pattern,
not a secret, so the template database the database tests copy can be sealed once and every process agrees on it.
Never use it outside tests.
