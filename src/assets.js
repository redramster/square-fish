/** Address of a file in public/, valid wherever the game is hosted. */
export function assetUrl(path) {
  return `${import.meta.env.BASE_URL}${path}`;
}
