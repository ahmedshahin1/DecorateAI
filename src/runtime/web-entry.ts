/**
 * Desktop app: starts the Next.js standalone server (argv[2]) and ends it when the app goes away. The app holds this
 * process's stdin open; when the app closes or crashes the pipe ends, so the website never outlives the app (any OS).
 */
import { pathToFileURL } from "node:url";

const server = process.argv[2];
if (!server) {
  console.error("usage: web-entry <server.js>");
  process.exit(2);
}
process.stdin.on("end", () => process.exit(0));
process.stdin.on("error", () => process.exit(0));
process.stdin.resume();
void import(pathToFileURL(server).href);
