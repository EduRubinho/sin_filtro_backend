import type { EventStatus } from './Event.ts';

export type PlanStatus = Exclude<EventStatus, 'draft'>;
export type PlanRelation = 'organizer' | 'participant';

export interface UserPlan {
  id: string;
  title: string;
  locationName: string;
  /** Miniatura pública de la imagen principal, o null para usar la imagen de respaldo. */
  thumbUrl: string | null;
  startsAt: string;
  endsAt: string;
  status: PlanStatus;
  capacity: number | null;
  participantCount: number;
  relation: PlanRelation;
  chatAvailable: boolean;
  chatReadOnly: boolean;
  unreadCount: number;
}

export interface UserPlans {
  organized: UserPlan[];
  participating: UserPlan[];
}
