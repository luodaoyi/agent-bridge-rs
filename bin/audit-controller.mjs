#!/usr/bin/env node
import { main } from '../scripts/audit-controller.mjs';

try {
  await main();
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message }));
  process.exitCode = 1;
}
