/**
 * Resolves a same-origin public asset path against the deployed base URL. Works in
 * windows, workers and anywhere Vite injects `BASE_URL`.
 */
export function assetUrl(path: string): string {
  const root = import.meta.env.BASE_URL || '/';
  const joined = `${root.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
  return new URL(joined, globalThis.location.origin).href;
}
