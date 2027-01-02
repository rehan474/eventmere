// Copies the platform-neutral core into apps/web/core so the static demo
// runs the exact same code as the tests. Run after changing packages/core.
import { copyFile, mkdir } from "node:fs/promises";
await mkdir(new URL("../apps/web/core/", import.meta.url), { recursive: true });
for (const f of ["index.mjs", "ingest.mjs", "delivery.mjs", "scenario.mjs", "platform.mjs", "passkey.mjs"])
  await copyFile(new URL(`../packages/core/src/${f}`, import.meta.url), new URL(`../apps/web/core/${f}`, import.meta.url));
await copyFile(new URL("../packages/db/src/postgres.mjs", import.meta.url), new URL("../apps/web/core/postgres.mjs", import.meta.url));
console.log("web core synced");
