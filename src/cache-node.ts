// File cache for the Node CLI: keeps DigiKey responses in .cache/digikey so repeated runs
// don't burn the ~1,000 calls/day limit. Not used in Sim (Sim gets the in-memory cache).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { CacheEntry, CacheStore } from "./digikey.ts";

const DIR = ".cache/digikey";
const file = (key: string) => `${DIR}/${createHash("sha1").update(key).digest("hex")}.json`;

export const fileCache: CacheStore = {
  async get(key) {
    try {
      return JSON.parse(await readFile(file(key), "utf8")) as CacheEntry;
    } catch {
      return undefined;
    }
  },
  async set(key, value) {
    await mkdir(DIR, { recursive: true });
    await writeFile(file(key), JSON.stringify(value));
  },
};
