// These are build inputs. The installed app needs no network to load English.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const base = "https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/models/";
const directory = fileURLToPath(new URL("../models/", import.meta.url));
const inputs = {
  "en-ru-uk.tzf.gz": "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
  "silero_vad.onnx.gz": "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
};

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

await mkdir(directory, { recursive: true });
for (const [name, expected] of Object.entries(inputs)) {
  const destination = join(directory, name);
  try {
    if (await digest(destination) === expected) continue;
    throw new Error(`Unexpected checksum for ${name}. Inspect the existing file before rebuilding.`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const work = await mkdtemp(join(directory, ".download-"));
  try {
    const response = await fetch(new URL(name, base), { signal: AbortSignal.timeout(180_000) });
    if (!response.ok || !response.body) throw new Error(`Could not download ${name} (HTTP ${response.status}).`);
    const file = join(work, basename(name));
    await pipeline(Readable.fromWeb(response.body), createWriteStream(file));
    if (await digest(file) !== expected) throw new Error(`Checksum mismatch for ${name}.`);
    await rename(file, destination);
  } finally {
    await rm(work, { force: true, recursive: true });
  }
}
