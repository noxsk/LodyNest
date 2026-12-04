#!/usr/bin/env node
import { runCli } from '../src/main.ts';

runCli(process.argv.slice(2)).catch((error) => {
  console.error(`[lodynest] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
