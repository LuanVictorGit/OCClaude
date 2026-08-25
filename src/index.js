#!/usr/bin/env node
import { startServer } from "./server/index.js";
import { config } from "./config/index.js";
import { logger } from "./utils/logger.js";

async function main() {
  try {
    await startServer(config);
  } catch (err) {
    logger.error("Falha ao iniciar servidor", { error: err.message });
    process.exit(1);
  }
}

// Só iniciar automaticamente se este arquivo for entrypoint
if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("src/index.js") || process.argv[1]?.endsWith("src\\index.js")) {
  main();
}

export { startServer } from "./server/index.js";
export { createServer } from "./server/index.js";
export { config, loadConfig } from "./config/index.js";
