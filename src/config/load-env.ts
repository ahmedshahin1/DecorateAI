/** Loads .env.local / .env for standalone Node processes (worker, scripts). Next.js loads them itself. */
for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {
    /* file absent: fine */
  }
}
export {};
