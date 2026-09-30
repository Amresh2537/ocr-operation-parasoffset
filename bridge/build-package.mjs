import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const bridgeDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(bridgeDirectory, "..");
const outputDirectory = path.join(projectDirectory, "release", "paras-tally-bridge");
const bridgeFiles = [
  "config.mjs",
  "controls.js",
  "index.html",
  "install-autostart.cmd",
  "install-autostart.ps1",
  "server.mjs",
  "start-bridge.cmd",
  "STANDALONE-SETUP.txt",
  "tally.mjs",
  "uninstall-autostart.cmd",
];

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });

for (const file of bridgeFiles) {
  await copyFile(path.join(bridgeDirectory, file), path.join(outputDirectory, file));
}
await copyFile(path.join(projectDirectory, "public", "paras-offset-logo.png"), path.join(outputDirectory, "paras-offset-logo.png"));

console.log("Standalone Tally bridge package created:");
console.log(outputDirectory);
console.log("Copy only the paras-tally-bridge folder to the Tally computer.");
