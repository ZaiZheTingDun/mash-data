import type { Region } from "../../shared/regions.ts";
export interface NiceServantAssetGroup {
  ascension?: Record<string, string>;
  costume?: Record<string, string>;
  // Upstream costume URLs that returned 404; retry on every image update.
  missingCostume?: Record<string, string>;
}

export interface NiceServantExtraAssets {
  commands?: NiceServantAssetGroup;
  faces?: NiceServantAssetGroup;
  narrowFigure?: NiceServantAssetGroup;
  charaGraph?: NiceServantAssetGroup;
}

export interface NiceServantCostume {
  id: number;
  costumeCollectionNo?: number;
  battleCharaId: number;
  shortName?: string;
  name?: string;
  [key: string]: unknown;
}

export interface NiceServantProfile {
  costume?: Record<string, NiceServantCostume>;
  [key: string]: unknown;
}

export interface ServantTrait {
  id: number;
  name?: string;
}

export interface ServantTraitOverrides {
  ascension?: Record<string, ServantTrait[]>;
  costume?: Record<string, ServantTrait[]>;
}

export interface ServantCostOverrides {
  ascension?: Record<string, number>;
  costume?: Record<string, number>;
}

export interface ServantTraitAddition {
  idx: number;
  trait: ServantTrait[];
  limitCount: number;
  condType: string;
  condId: number;
  condNum: number;
  eventId: number;
  startedAt: number;
  endedAt: number;
}

export interface NiceServant {
  id: number;
  cost?: number;
  traits?: ServantTrait[];
  traitAdd?: ServantTraitAddition[];
  extraAssets?: NiceServantExtraAssets;
  profile?: NiceServantProfile;
  [key: string]: unknown;
}

export interface BasicServant {
  id: number;
  collectionNo: number;
  name: string;
  originalName?: string;
  type: string;
  flag?: string;
  flags?: string[];
  classId?: number;
  className?: string;
  attribute?: string;
  rarity: number;
  atkMax: number;
  hpMax: number;
  face: string;
  [key: string]: unknown;
}

export interface BasicEquip {
  id: number;
  collectionNo: number;
  name: string;
  originalName?: string;
  type: string;
  flag?: string;
  flags?: string[];
  rarity: number;
  atkMax: number;
  hpMax: number;
  face: string;
  [key: string]: unknown;
}

export interface NiceEquip {
  id: number;
  collectionNo: number;
  name: string;
  rarity: number;
  cost?: number;
  extraAssets: Record<string, Record<string, Record<string, string>>>;
  script?: { maleImage?: NiceEquip["extraAssets"]; [key: string]: unknown };
  skills: Array<Record<string, unknown>>;
  bondEquipOwner?: number | null;
  valentineEquipOwner?: number | null;
  [key: string]: unknown;
}

export interface BasicEvent {
  id: number;
  name: string;
  [key: string]: unknown;
}

export interface NiceMysticCodeAssetItem {
  male?: string;
  female?: string;
}

export interface NiceMysticCodeExtraAssets {
  item?: NiceMysticCodeAssetItem;
  masterFace?: NiceMysticCodeAssetItem;
  masterFigure?: NiceMysticCodeAssetItem;
}

export interface NiceMysticCode {
  id: number;
  name: string;
  extraAssets?: NiceMysticCodeExtraAssets;
  skills?: Array<{ icon?: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

export type { Region } from "../../shared/regions.ts";

export interface AtlasDataVersion {
  hash: string;
  timestamp: number;
}

export type AtlasDataVersions = Partial<Record<Region, AtlasDataVersion>>;

export interface AtlasChangeEntity {
  id: number;
  collectionNo?: number;
  [key: string]: unknown;
}

export interface AtlasChangeRecord {
  commit: string;
  timestamp: number;
  changes: {
    svt: AtlasChangeEntity[];
    ce: AtlasChangeEntity[];
    skill: AtlasChangeEntity[];
    buff: AtlasChangeEntity[];
    np: AtlasChangeEntity[];
    func: AtlasChangeEntity[];
  };
}
