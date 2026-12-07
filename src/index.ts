import { fetchNewPools } from "./data/geckoterminal.js";
import { hasApiKey } from "./data/coingecko.js";

async function main(): Promise<void> {
  console.log("GRAVEYARD — survivorship-free Solana DEX backtester");
  console.log(`CoinGecko Analyst key: ${hasApiKey() ? "present (server-side)" : "not set — keyless mode"}`);
  const pools = await fetchNewPools(1);
  console.log(`Keyless check: ${pools.length} new Solana pools fetched.`);
  for (const p of pools.slice(0, 5)) {
    console.log(`- ${p.name} reserve=$${p.reserveUsd ?? "?"} created=${p.poolCreatedAt ?? "?"}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
