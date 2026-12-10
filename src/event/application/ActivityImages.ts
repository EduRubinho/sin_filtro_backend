import type { PhotoStorage } from '../../album/domain/Album.ts';
import { InvalidArgumentError } from '../../shared/domain/InvalidArgumentError.ts';
import { EventNotFoundError, eventId } from '../domain/Event.ts';
import { storageKey, uploadId, type ActivityImageProcessor, type ActivityImageRepository } from '../domain/ActivityImage.ts';

/** Imágenes públicas de presentación: solo el organizador las gestiona; cualquiera puede verlas. */
export class ActivityImages {
  private readonly repository: ActivityImageRepository;
  private readonly storage: PhotoStorage;
  private readonly images: ActivityImageProcessor;
  constructor(repository: ActivityImageRepository, storage: PhotoStorage, images: ActivityImageProcessor) {
    this.repository = repository; this.storage = storage; this.images = images;
  }
  list(id: unknown) { return this.repository.list(eventId(id)); }
  async upload(id: unknown, organizerId: string, key: unknown, body: unknown) {
    const upload = uploadId(key);
    if (!Buffer.isBuffer(body) || !body.length || body.length > 8 * 1024 * 1024) throw new InvalidArgumentError('Envía una imagen JPEG de hasta 8 MB.');
    const image = await this.images.presentation(body);
    return this.repository.add(eventId(id), eventId(organizerId), upload, image, this.storage);
  }
  async remove(id: unknown, imageId: unknown, organizerId: string) {
    const keys = await this.repository.remove(eventId(id), eventId(imageId), eventId(organizerId));
    // Se borra el archivo después de confirmar la fila; un fallo deja un huérfano, no una imagen rota.
    await Promise.all(keys.map(key => this.storage.remove(key).catch(() => console.error('Archivo de imagen pendiente de limpieza.'))));
  }
  makePrimary(id: unknown, imageId: unknown, organizerId: string) {
    return this.repository.makePrimary(eventId(id), eventId(imageId), eventId(organizerId));
  }
  async content(key: unknown) {
    const found = await this.repository.findKey(storageKey(key));
    if (!found) throw new EventNotFoundError();
    return this.storage.read(found);
  }
}
