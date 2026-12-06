import regions from "./regions.json" with { type: "json" };

export type Region = keyof typeof regions;
export const REGIONS = Object.keys(regions) as Region[];
export const PRIMARY_REGION = REGIONS[0]!;

export function regionRecord<T>(value: (region: Region) => T): Record<Region, T> {
  return Object.fromEntries(REGIONS.map(region => [region, value(region)])) as Record<Region, T>;
}

export async function readRegions<T>(read: (region: Region) => Promise<T>): Promise<Record<Region, T>> {
  const entries = await Promise.all(REGIONS.map(async region => [region, await read(region)] as const));
  return Object.fromEntries(entries) as Record<Region, T>;
}

export function regionSuffix(region: Region, separator = "-"): string {
  return region === PRIMARY_REGION ? "" : `${separator}${region.toLowerCase()}`;
}
