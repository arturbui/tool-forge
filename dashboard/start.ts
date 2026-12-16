// npm run dashboard [-- --sample] [-- --port N]
// Reads $FORGE_REGISTRY/log.jsonl (default registry/log.jsonl), or the synthetic dashboard/sample-log.jsonl with --sample.
// Listens on 127.0.0.1 only. Works offline: the page has no external assets.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDashboardServer, displayPath } from "./server.js";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: npm run dashboard [-- --sample] [-- --port 4321]\n  FORGE_REGISTRY=<dir>  read <dir>/log.jsonl instead of registry/log.jsonl");
  process.exit(0);
}
const sample = args.includes("--sample");
const portArg = args.indexOf("--port");
const port = Number(portArg >= 0 ? args[portArg + 1] : process.env.PORT ?? 4321);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`Invalid port: ${portArg >= 0 ? args[portArg + 1] : process.env.PORT}`);
  process.exit(1);
}
const logFile = sample
  ? fileURLToPath(new URL("./sample-log.jsonl", import.meta.url))
  : path.resolve(process.env.FORGE_REGISTRY ?? "registry", "log.jsonl");

const server = createDashboardServer({ logFile, sample });
server.on("error", (err: NodeJS.ErrnoException) => {
  console.error(err.code === "EADDRINUSE" ? `Port ${port} is in use. Try: npm run dashboard -- --port ${port + 1}` : err);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  const addr = server.address();
  const actual = typeof addr === "object" && addr ? addr.port : port;
  console.log(`tool-forge dashboard: http://127.0.0.1:${actual}/`);
  console.log(sample ? `Showing SYNTHETIC sample data from ${displayPath(logFile)}` : `Reading ${displayPath(logFile)}`);
  console.log("Press Ctrl+C to stop.");
});
