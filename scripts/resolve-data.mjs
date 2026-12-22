#!/usr/bin/env node
/**
 * resolve-data.mjs — Pin fdex's data to one FDP release on R2.
 *
 * Reads the release manifest from the public R2 bucket and writes
 * src/lib/config/dataIndex.json, mapping each published file's basename to its
 * absolute URL. dataUrl() reads this index at build time; files that are not in
 * the release fall back to the local data/ folder.
 *
 * Environment:
 *   FDP_DATA_BASE   public base URL of the bucket (default: production r2.dev URL)
 *   FDP_RELEASE     release id to pin (default: whatever latest.json names)
 *
 * Usage (from frontend/):
 *   FDP_DATA_BASE=https://pub-....r2.dev node scripts/resolve-data.mjs
 *
 * @throws {Error} If the manifest cannot be fetched or two published files share a basename.
 */
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename } from 'node:path';

const DEFAULT_BASE = 'https://pub-b6b407b5f6ab4a76bbefa7abacefecd2.r2.dev';
const base = (process.env.FDP_DATA_BASE ?? DEFAULT_BASE).replace(/\/$/, '');
const here = dirname(fileURLToPath(import.meta.url));
const outPath = join(here, '..', 'src', 'lib', 'config', 'dataIndex.json');

/**
 * Fetch and parse a JSON document, failing loudly on HTTP errors.
 *
 * @param {string} url - Absolute URL to fetch.
 * @returns {Promise<any>} Parsed JSON body.
 * @throws {Error} On a non-2xx response.
 */
async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} failed: ${res.status}`);
  return res.json();
}

const pointer = process.env.FDP_RELEASE
  ? { manifest: `releases/${process.env.FDP_RELEASE}/manifest.json` }
  : await getJson(`${base}/latest.json`);
const manifest = await getJson(`${base}/${pointer.manifest}`);
const releasePrefix = `releases/${manifest.release}`;

/** @type {Record<string, string>} */
const files = {};
const INDEXED_EXTENSIONS = ['.geojson', '.json', '.yml'];
for (const entry of manifest.files) {
  if (!entry.path.startsWith('repos/main/')) continue;
  if (!INDEXED_EXTENSIONS.some((ext) => entry.path.endsWith(ext))) continue;
  const name = basename(entry.path);
  if (name in files) {
    throw new Error(`basename collision in release ${manifest.release}: ${name}`);
  }
  files[name] = `${base}/${releasePrefix}/${entry.path}`;
}

await writeFile(outPath, JSON.stringify({ release: manifest.release, files }, null, 2) + '\n');
console.log(`dataIndex: release ${manifest.release}, ${Object.keys(files).length} files -> ${outPath}`);
