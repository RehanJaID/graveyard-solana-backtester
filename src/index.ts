// Load .env (if present) before importing the server, so COINGECKO_API_KEY
// and host overrides are read from the environment only. The key is never
// logged, sent to the browser, or written to disk by the app.
try {
  process.loadEnvFile();
} catch {
  // No .env file — snapshot + keyless mode, which is a supported path.
}

const { startServer } = await import("./ui/server.js");

startServer().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
