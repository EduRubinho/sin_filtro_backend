import { InvalidArgumentError } from '../../shared/domain/InvalidArgumentError.ts';

export const MAP_PAGE_SIZE = 200;
export interface RadiusSearch { latitude: number; longitude: number; radiusMeters: number }
export interface MapBounds { south: number; west: number; north: number; east: number }
/** Activas: todo el área visible, sin radio fijo. Finalizadas: radio elegido por la persona. */
export type MapSearch =
  | { phase: 'active'; bounds: MapBounds; viewerId?: string }
  | ({ phase: 'finished'; viewerId?: string } & RadiusSearch);
export interface MapActivity {
  phase: 'upcoming' | 'ongoing' | 'finished';
  id: string; title: string; description: string; locationName: string;
  latitude: number; longitude: number; startsAt: string; endsAt: string; timeZone: string;
  price: number; distanceMeters: number;
  /** Miniatura pública de la imagen principal; nunca una foto del álbum. */
  thumbUrl: string | null;
}
export interface MapActivities { activities: MapActivity[]; hasMore: boolean }

function number(value: unknown): number {
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) || !Number.isFinite(Number(value))) {
    throw new InvalidArgumentError('Coordenadas y radio deben ser números válidos.');
  }
  return Number(value);
}

/** Búsqueda por radio, compartida por Finalizadas y los álbumes cercanos. */
export function mapSearch(input: Record<string, unknown>): RadiusSearch {
  if (Object.keys(input).some(key => !['lat', 'lng', 'radiusMeters'].includes(key))) throw new InvalidArgumentError('Parámetros de búsqueda inválidos.');
  const latitude = number(input.lat), longitude = number(input.lng), radiusMeters = number(input.radiusMeters ?? '5000');
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || radiusMeters <= 0 || radiusMeters > 10000) {
    throw new InvalidArgumentError('Latitud: −90 a 90; longitud: −180 a 180; radio: mayor que 0 y hasta 10000 metros.');
  }
  return { latitude, longitude, radiusMeters };
}

export function mapBounds(input: Record<string, unknown>): MapBounds {
  if (Object.keys(input).some(key => !['south', 'west', 'north', 'east'].includes(key))) throw new InvalidArgumentError('Parámetros del área inválidos.');
  const south = number(input.south), west = number(input.west), north = number(input.north), east = number(input.east);
  if (Math.abs(south) > 90 || Math.abs(north) > 90 || Math.abs(west) > 180 || Math.abs(east) > 180 || south >= north || west >= east) {
    throw new InvalidArgumentError('Área del mapa inválida: south < north y west < east dentro de los rangos geográficos.');
  }
  return { south, west, north, east };
}

export function mapQuery(input: Record<string, unknown>): MapSearch {
  const { phase = 'active', ...rest } = input;
  if (phase === 'active') return { phase, bounds: mapBounds(rest) };
  if (phase === 'finished') return { phase, ...mapSearch(rest) };
  throw new InvalidArgumentError('Filtro de mapa inválido.');
}
