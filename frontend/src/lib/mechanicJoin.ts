/** Mechanic sign-up preview (nothing is saved): which mills fall inside a shop's service radius. */

export interface Point { lat: number; lng: number }

/** Mysuru, the sandbox's default mill area. */
export const DEFAULT_SHOP: Point = { lat: 12.2958, lng: 76.6394 };

/** Great-circle distance in km. */
export function distanceKm(a: Point, b: Point): number {
  const r = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
}

/** Example flour mills around Mysuru (fictional), at fixed bearings and distances so the preview is stable. */
export const EXAMPLE_MILLS: (Point & { name: string })[] = [
  [3, 20], [5, 140], [6, 260], [8, 75], [9, 200], [11, 320], [12, 15], [14, 110],
  [16, 230], [18, 290], [20, 50], [22, 170], [25, 250], [27, 340], [29, 95],
].map(([km, deg], i) => {
  const rad = (deg * Math.PI) / 180;
  return {
    name: `Mill ${i + 1}`,
    lat: DEFAULT_SHOP.lat + (km * Math.cos(rad)) / 111.32,
    lng: DEFAULT_SHOP.lng + (km * Math.sin(rad)) / (111.32 * Math.cos((DEFAULT_SHOP.lat * Math.PI) / 180)),
  };
});

/** Mills the mechanic would get jobs from: inside the radius, nearest first. */
export function millsInRange<T extends Point>(shop: Point, radiusKm: number, mills: T[]): (T & { km: number })[] {
  return mills.map((m) => ({ ...m, km: distanceKm(shop, m) }))
    .filter((m) => m.km <= radiusKm)
    .sort((a, b) => a.km - b.km);
}

export const SKILLS = [
  { id: "bearing", label: "Bearings" }, { id: "belt", label: "Belts" }, { id: "alignment", label: "Alignment" },
  { id: "balancing", label: "Balancing" }, { id: "motor", label: "Motor rewinding" }, { id: "electrical", label: "Electrical" },
  { id: "tightening", label: "Bolts and mounts" }, { id: "general", label: "General" },
];
