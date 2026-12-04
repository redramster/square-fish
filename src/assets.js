// The single-file package (tools/pack.mjs) embeds every asset as a data URL in
// this global map, keyed by the same relative path the dev server uses.
export function assetUrl(path) {
  return globalThis.__SQUAREFISH_ASSETS?.[path] ?? `${import.meta.env.BASE_URL}${path}`;
}
