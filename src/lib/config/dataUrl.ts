import dataIndex from './dataIndex.json';

/**
 * Published data index written by scripts/resolve-data.mjs.
 */
interface DataIndex {
  /** Release id the index was pinned to. */
  release: string;
  /** Map of file basename to absolute R2 URL. */
  files: Record<string, string>;
}

const index = dataIndex as DataIndex;

/**
 * Resolve a data file to a URL.
 *
 * Files in the pinned FDP release resolve to R2. Anything else falls back to
 * the local data/ folder under the app's base path.
 *
 * @param file - Path relative to the data root, e.g. "boundaries/congress/congress_enacted_24_2024update.geojson".
 * @returns Absolute R2 URL when published, otherwise a base-relative local path.
 */
export function dataUrl(file: string): string {
  const name = file.split('/').pop() ?? file;
  return index.files[name] ?? `${import.meta.env.BASE_URL}data/${file}`;
}
