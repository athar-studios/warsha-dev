// CLI banners may include a product name around the semantic version.
export function isEngineBehind(
  installed: string | null | undefined,
  latest: string | undefined
): boolean {
  const parse = (value: string | null | undefined): number[] | null => {
    const match = value?.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
    return match ? match.slice(1).map(Number) : null;
  };
  const current = parse(installed);
  const available = parse(latest);
  if (!current || !available) return false;
  for (let index = 0; index < 3; index += 1) {
    if (current[index] !== available[index]) return current[index] < available[index];
  }
  return false;
}
