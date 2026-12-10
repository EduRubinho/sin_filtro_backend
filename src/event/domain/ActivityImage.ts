import { InvalidArgumentError } from '../../shared/domain/InvalidArgumentError.ts';
import type { PhotoStorage } from '../../album/domain/Album.ts';
import type { ActivityImage } from './Event.ts';

/** Imágenes públicas de presentación. Son independientes de las fotos del álbum y de su privacidad. */
export const MAX_ACTIVITY_IMAGES = 5;
const STORAGE_KEY = /^[a-f0-9-]{36}\.jpg$/;

export interface ProcessedActivityImage { data: Buffer; width: number; height: number; thumb: Buffer }
export interface ActivityImageProcessor { presentation(data: Buffer): Promise<ProcessedActivityImage> }
export interface ActivityImageRepository {
  list(activityId: string): Promise<ActivityImage[]>;
  add(activityId: string, organizerId: string, uploadId: string, image: ProcessedActivityImage, storage: PhotoStorage): Promise<ActivityImage>;
  remove(activityId: string, imageId: string, organizerId: string): Promise<string[]>;
  makePrimary(activityId: string, imageId: string, organizerId: string): Promise<ActivityImage[]>;
  /** Devuelve la clave si pertenece a una imagen vigente de una actividad no eliminada. */
  findKey(key: string): Promise<string | null>;
}

export function activityImageUrl(key: string) { return `/activity-images/${key}`; }
export function storageKey(value: unknown): string {
  if (typeof value !== 'string' || !STORAGE_KEY.test(value)) throw new InvalidArgumentError('Imagen inválida.');
  return value;
}
export function uploadId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(value)) throw new InvalidArgumentError('Identificador de subida inválido.');
  return value;
}
