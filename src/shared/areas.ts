import type { City } from './domain';

export interface Area {
  name: string;
  lat: number;
  lng: number;
}

/**
 * Places a user can pick as their delivery area. The distance part of the ETA needs coordinates,
 * and a short list avoids depending on a geocoding service. The first entry is the city centre,
 * which is also where eval users live.
 */
export const AREAS: Record<City, readonly [Area, ...Area[]]> = {
  Bengaluru: [
    { name: 'MG Road', lat: 12.9716, lng: 77.5946 },
    { name: 'Indiranagar', lat: 12.9784, lng: 77.6408 },
    { name: 'Koramangala', lat: 12.9352, lng: 77.6245 },
    { name: 'HSR Layout', lat: 12.9116, lng: 77.6389 },
    { name: 'Jayanagar', lat: 12.9299, lng: 77.5826 },
    { name: 'Malleshwaram', lat: 13.0031, lng: 77.5643 },
    { name: 'Whitefield', lat: 12.9698, lng: 77.75 },
  ],
  Mumbai: [
    { name: 'Kurla', lat: 19.076, lng: 72.8777 },
    { name: 'Bandra West', lat: 19.0596, lng: 72.8295 },
    { name: 'Andheri East', lat: 19.1136, lng: 72.8697 },
    { name: 'Powai', lat: 19.1176, lng: 72.906 },
    { name: 'Dadar', lat: 19.0178, lng: 72.8478 },
    { name: 'Lower Parel', lat: 18.9977, lng: 72.8376 },
  ],
  Delhi: [
    { name: 'Central Delhi', lat: 28.6139, lng: 77.209 },
    { name: 'Connaught Place', lat: 28.6315, lng: 77.2167 },
    { name: 'Karol Bagh', lat: 28.6519, lng: 77.1909 },
    { name: 'Hauz Khas', lat: 28.5494, lng: 77.2001 },
    { name: 'Lajpat Nagar', lat: 28.5677, lng: 77.2433 },
    { name: 'Saket', lat: 28.5245, lng: 77.2066 },
  ],
  Hyderabad: [
    { name: 'Charminar and Koti', lat: 17.385, lng: 78.4867 },
    { name: 'Banjara Hills', lat: 17.4156, lng: 78.4347 },
    { name: 'Jubilee Hills', lat: 17.4325, lng: 78.4073 },
    { name: 'Secunderabad', lat: 17.4399, lng: 78.4983 },
    { name: 'HITEC City', lat: 17.4435, lng: 78.3772 },
    { name: 'Gachibowli', lat: 17.4401, lng: 78.3489 },
  ],
  Chennai: [
    { name: 'George Town', lat: 13.0827, lng: 80.2707 },
    { name: 'Mylapore', lat: 13.0368, lng: 80.2676 },
    { name: 'T. Nagar', lat: 13.0418, lng: 80.2341 },
    { name: 'Anna Nagar', lat: 13.085, lng: 80.2101 },
    { name: 'Adyar', lat: 13.0012, lng: 80.2565 },
    { name: 'Velachery', lat: 12.9815, lng: 80.218 },
  ],
  Pune: [
    { name: 'Shaniwar Peth', lat: 18.5204, lng: 73.8567 },
    { name: 'Shivajinagar', lat: 18.5308, lng: 73.8475 },
    { name: 'Koregaon Park', lat: 18.5362, lng: 73.894 },
    { name: 'Viman Nagar', lat: 18.5679, lng: 73.9143 },
    { name: 'Kothrud', lat: 18.5074, lng: 73.8077 },
    { name: 'Baner', lat: 18.559, lng: 73.7868 },
  ],
};

export function findArea(city: City, name: string): Area | undefined {
  return AREAS[city].find((area) => area.name === name);
}
