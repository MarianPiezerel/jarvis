import { startApi } from "./app.js";

startApi().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
