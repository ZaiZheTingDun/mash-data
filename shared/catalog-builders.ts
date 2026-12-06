import type { CatalogEvent, EventCatalog, EventItem, EventItemsCatalog } from "./event-catalogs.ts";
import { PRIMARY_REGION, REGIONS, regionRecord, type Region } from "./regions.ts";

type LocalizedNames = Partial<Record<`name${Region}`, string | null>>;
type ResourceEventItem = Omit<EventItem, "detail"> & LocalizedNames;
type EventDates = Pick<CatalogEvent, "noticeAt" | "startedAt" | "endedAt" | "finishedAt">;
type ResourceEventRegion = EventDates & Partial<Pick<CatalogEvent, "type" | "warIds">>;
type ResourceEvent = Pick<CatalogEvent, "id" | "type" | "name" | "warIds">
  & LocalizedNames & Record<Region, ResourceEventRegion | null>;

function mergeRegionalRows<T extends { id: number; name: string }>(
  regions: Partial<Record<Region, T[]>>,
): Array<{ base: T; rows: Partial<Record<Region, T>>; names: LocalizedNames }> {
  const groups = new Map<number, { base: T; rows: Partial<Record<Region, T>> }>();
  for (const region of REGIONS) {
    for (const row of regions[region] ?? []) {
      const entry = groups.get(row.id) ?? { base: row, rows: {} };
      entry.rows[region] = row;
      groups.set(row.id, entry);
    }
  }
  const localized = REGIONS.filter(region => region !== PRIMARY_REGION);
  return [...groups.values()].sort((a, b) => a.base.id - b.base.id).map(entry => ({
    ...entry,
    names: Object.fromEntries(localized.map(region => [`name${region}`, entry.rows[region]?.name ?? null])),
  }));
}

export function buildEventItemResources(catalog: EventItemsCatalog): {
  schemaVersion: 2;
  items: ResourceEventItem[];
} {
  const items = mergeRegionalRows(catalog.regions).map(({ base, names }): ResourceEventItem => ({
    id: base.id, type: base.type, name: base.name, ...names,
    background: base.background, icon: base.icon,
    ...(base.missingIcon ? { missingIcon: base.missingIcon } : {}),
  }));
  return { schemaVersion: 2, items };
}

function eventRegion(event: CatalogEvent | undefined, base: CatalogEvent): ResourceEventRegion | null {
  if (!event) return null;
  return {
    noticeAt: event.noticeAt, startedAt: event.startedAt,
    endedAt: event.endedAt, finishedAt: event.finishedAt,
    ...(event.type !== base.type ? { type: event.type } : {}),
    ...(JSON.stringify(event.warIds) !== JSON.stringify(base.warIds) ? { warIds: event.warIds } : {}),
  };
}

export function buildEventResources(catalog: EventCatalog): {
  schemaVersion: 2;
  events: ResourceEvent[];
} {
  const events = mergeRegionalRows(catalog.regions).map(({ base, names, rows }): ResourceEvent => ({
    id: base.id, type: base.type, name: base.name, ...names, warIds: base.warIds,
    ...regionRecord(region => eventRegion(rows[region], base)),
  }));
  return { schemaVersion: 2, events };
}
