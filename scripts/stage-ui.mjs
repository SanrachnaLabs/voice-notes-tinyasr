import { cp, mkdir, rm } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const output = new URL("dist/", root);
await rm(output, { force: true, recursive: true });
await mkdir(output);
await cp(new URL("ui/", root), output, { recursive: true });
