import { UserGetPublicProfile } from '../../user/application/UserGetPublicProfile.ts';
import { Albums } from '../../album/application/Albums.ts';
import { PostgresAlbumRepository } from '../../album/infrastructure/PostgresAlbumRepository.ts';
import { createPhotoStorage } from '../../album/infrastructure/createPhotoStorage.ts';
import { SharpImages } from '../../album/infrastructure/LocalPhotoStorage.ts';
import { EventManagement } from '../../event/application/EventManagement.ts';
import { PostgresEventRepository } from '../../event/infrastructure/PostgresEventRepository.ts';
import { ActivityChat } from '../../event/application/ActivityChat.ts';
import { PostgresChatRepository } from '../../event/infrastructure/PostgresChatRepository.ts';
import { ActivityAttendance } from '../../event/application/ActivityAttendance.ts';
import { PostgresAttendanceRepository } from '../../event/infrastructure/PostgresAttendanceRepository.ts';
import { AttendancePin } from '../../event/infrastructure/AttendancePin.ts';
import { ActivityImages } from '../../event/application/ActivityImages.ts';
import { PostgresActivityImageRepository } from '../../event/infrastructure/PostgresActivityImageRepository.ts';
import { OrganizerReviews } from '../../event/application/OrganizerReviews.ts';
import { PostgresReviewRepository } from '../../event/infrastructure/PostgresReviewRepository.ts';
import { UserRegister } from '../../user/application/UserRegister.ts';
import { UserUpdateProfile } from '../../user/application/UserUpdateProfile.ts';
import { UserLogin } from '../../user/application/UserLogin.ts';
import { UserGetCurrent } from '../../user/application/UserGetCurrent.ts';
import { UserLogout } from '../../user/application/UserLogout.ts';
import { UserCreate } from '../../user/application/UserCreate.ts';
import { UserGetAll } from '../../user/application/UserGetAll.ts';
import { UserGetOneById } from '../../user/application/UserGetOneById.ts';
import { UserEdit } from '../../user/application/UserEdit.ts';
import { UserDelete } from '../../user/application/UserDelete.ts';
import { UserAvatarManage } from '../../user/application/UserAvatarManage.ts';
import type { PhotoStorage } from '../../album/domain/Album.ts';
import type { AvatarProcessor } from '../../user/domain/UserAvatar.ts';
import type { UserRepository } from '../../user/domain/UserRepository.ts';
import type { PasswordVerifier } from '../../user/domain/PasswordVerifier.ts';
import type { PasswordHasher } from '../../user/domain/PasswordHasher.ts';
import type { SessionRepository } from '../../user/domain/SessionRepository.ts';
import { UserEmail } from '../../user/domain/UserEmail.ts';
import { PostgresUserRepository } from '../../user/infrastructure/PostgresUserRepository.ts';
import { memorySessions } from '../../user/infrastructure/InMemorySessionRepository.ts';
import { scryptPasswords } from '../../user/infrastructure/ScryptPasswords.ts';
import type { AppConfig } from './Env.ts';
import { createPostgresPool } from './Postgres.ts';

// Único punto de composición: los casos de uso reciben puertos, nunca otros casos.
export class ServiceContainer {
  readonly user: {
    register: UserRegister;
    updateProfile: UserUpdateProfile;
    login: UserLogin;
    getCurrent: UserGetCurrent;
    logout: UserLogout;
    create: UserCreate;
    getAll: UserGetAll;
    getOneById: UserGetOneById;
  getPublicProfile: UserGetPublicProfile;
    edit: UserEdit;
    delete: UserDelete;
    avatar?: UserAvatarManage;
  };

  constructor(users: UserRepository, passwords: PasswordVerifier & PasswordHasher, sessions: SessionRepository, avatars?: { storage: PhotoStorage; images: AvatarProcessor }) {
    this.user = {
      register: new UserRegister(users, passwords, sessions),
      updateProfile: new UserUpdateProfile(users, sessions),
      login: new UserLogin(users, passwords, sessions),
      getCurrent: new UserGetCurrent(users, sessions),
      logout: new UserLogout(sessions),
      create: new UserCreate(users, passwords),
      getAll: new UserGetAll(users),
      getOneById: new UserGetOneById(users),
      getPublicProfile: new UserGetPublicProfile(users),
      edit: new UserEdit(users, passwords, sessions),
      delete: new UserDelete(users, sessions),
      ...(avatars ? { avatar: new UserAvatarManage(users, sessions, avatars.storage, avatars.images) } : {}),
    };
  }
}

export async function createServiceContainer(config: AppConfig) {
  const pool = createPostgresPool(config.databaseUrl);
  try {
    const users = new PostgresUserRepository(pool);
    await pool.query('SELECT 1');
    await users.findByEmail(new UserEmail('schema-check@invalid.example'));
    const storage = createPhotoStorage(), sharpImages = new SharpImages();
    const container = new ServiceContainer(users, await scryptPasswords(), memorySessions(), { storage: createPhotoStorage(process.env, 'avatars'), images: sharpImages });
    const events = new EventManagement(new PostgresEventRepository(pool));
    const chats = new ActivityChat(new PostgresChatRepository(pool));
    const attendance = new ActivityAttendance(new PostgresAttendanceRepository(pool, new AttendancePin(config.attendancePinSecret)));
    const albums = new Albums(new PostgresAlbumRepository(pool), storage, sharpImages);
    // Mismo almacenamiento privado, tablas separadas: las imágenes de presentación nunca son fotos del álbum.
    const activityImages = new ActivityImages(new PostgresActivityImageRepository(pool), storage, sharpImages);
    const reviews = new OrganizerReviews(new PostgresReviewRepository(pool));
    return { container, events, chats, attendance, albums, activityImages, reviews, close: () => pool.end() };
  } catch (error) {
    await pool.end();
    throw error;
  }
}
