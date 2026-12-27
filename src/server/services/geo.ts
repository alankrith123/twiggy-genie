export interface Point {
  lat: number;
  lng: number;
}

/** City scooter pace including traffic: 20 km/h. */
const MINUTES_PER_KM = 3;

/** Great-circle distance. */
export function distanceKm(a: Point, b: Point): number {
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export function travelMinutes(from: Point, to: Point): number {
  return Math.ceil(distanceKm(from, to) * MINUTES_PER_KM);
}
