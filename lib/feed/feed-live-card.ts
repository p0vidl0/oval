import type { feedPosts, trainingSessions } from "@/lib/db/schema";
import type {
  CancelSource,
  PaymentState,
  RegistrationStatus,
} from "@/lib/domain/registration/types";
import type { FeedLiveRental } from "@/lib/feed/feed-rental";
import { postPath } from "@/lib/feed/open-post-url";
import type { FeedPostMeta, FeedPostType } from "@/lib/feed/types";
import { formatPriceRub, formatTimeHm } from "@/lib/format/datetime";
import { isRegistrationOpen } from "@/lib/training/registration-rules";

type TrainingRow = typeof trainingSessions.$inferSelect;
type PostRow = typeof feedPosts.$inferSelect;

export type FeedLiveTraining = {
  sessionId: string;
  startsAt: string;
  endsAt: string | null;
  gatherAt: string | null;
  coachName: string | null;
  priceCents: number;
  currency: string;
  capacity: number | null;
  activeCount: number;
  registrationEnabled: boolean;
  onlinePaymentEnabled: boolean;
  status: "scheduled" | "cancelled";
  registrationOpensAt: string | null;
  registrationClosesAt: string | null;
};

export type FeedLiveCardActions = {
  canRegister: boolean;
  /** Карточки переноса/отмены → анонс тренировки. */
  trainingHref?: string;
  registerHref?: string;
  payHref?: string;
  payLabel?: string;
  externalHref?: string;
  metaExtra?: string;
};

export type FeedLiveCard = {
  postId: string;
  postSlug: string;
  type: FeedPostType;
  title: string;
  body: string;
  publishedAt: string;
  pinned: boolean;
  eventDate: string | null;
  training: FeedLiveTraining | null;
  images: { src: string; alt: string }[];
  imageCount: number;
  timeChange?: { oldTime: string; newTime: string };
  userBadge?: string;
  /** Активная запись текущего пользователя на тренировку анонса. */
  userRegistration: FeedUserRegistration | null;
  /** Аренда на анонсе. `null` — тариф выключен и своего заказа нет. */
  rental: FeedLiveRental | null;
  linkTitle: boolean;
  actions: FeedLiveCardActions;
};

export type FeedUserRegistration = {
  id: string;
  paymentState: PaymentState;
};

/** Пометка на карточке переноса/отмены для того, кто записан на тренировку. */
export function changePostUserNote(
  postType: FeedPostType,
  registration: {
    status: RegistrationStatus;
    paymentState: PaymentState;
    cancelledBy: CancelSource | null;
  } | null,
): string | undefined {
  if (!registration) return undefined;
  const active = registration.status === "active";
  if (postType === "training_rescheduled") {
    return active ? "Ваша запись сохранена" : undefined;
  }
  if (postType !== "training_cancelled") return undefined;
  if (active) {
    return registration.paymentState === "paid"
      ? "Вы оплатили — тренер оформит возврат или перенос"
      : undefined;
  }
  if (registration.paymentState === "refunded") return "Возврат оформлен";
  if (registration.paymentState === "moved") {
    return "Оплата перенесена на другую тренировку";
  }
  return registration.cancelledBy === "session_cancelled"
    ? "Ваша запись снята"
    : undefined;
}

export function formatTimeChangeFromMeta(
  postType: FeedPostType,
  meta: FeedPostMeta,
  trainingStartsAt: Date | undefined,
): { oldTime: string; newTime: string } | undefined {
  if (postType !== "training_rescheduled" || !meta.previousStartsAt) {
    return undefined;
  }
  return {
    oldTime: formatTimeHm(meta.previousStartsAt),
    newTime: formatTimeHm(
      meta.newStartsAt ?? trainingStartsAt ?? meta.previousStartsAt,
    ),
  };
}

export function buildFeedLiveCard(params: {
  post: PostRow;
  training: TrainingRow | null;
  activeCount: number;
  gallery: { src: string; alt: string }[];
  imageCount: number;
  timeChange?: { oldTime: string; newTime: string };
  eventDate: Date | null;
  isLoggedIn: boolean;
  userRegistration?: FeedUserRegistration | null;
  /** Slug анонса тренировки (для карточек переноса/отмены). */
  announcementPostSlug?: string | null;
  /** Пометка для записавшегося на карточке переноса/отмены. */
  userNote?: string;
  rental?: FeedLiveRental | null;
}): FeedLiveCard {
  const { post, training, activeCount } = params;
  const meta = (post.meta ?? {}) as FeedPostMeta;
  // Записаться, оплатить и отменить можно только из анонса; перенос/отмена ведут на него.
  const isAnnouncement = post.type === "training_announcement";
  const userRegistration = isAnnouncement
    ? (params.userRegistration ?? null)
    : null;

  const gate =
    isAnnouncement && training && !userRegistration
      ? isRegistrationOpen({
          now: new Date(),
          sessionStatus: training.status,
          startsAt: training.startsAt,
          registrationEnabled: training.registrationEnabled,
          registrationOpensAt: training.registrationOpensAt,
          registrationClosesAt: training.registrationClosesAt,
          activeCount,
          capacity: training.capacity,
          userHasActiveRegistration: false,
        })
      : null;
  const canRegister = Boolean(gate?.open);

  const due = userRegistration?.paymentState === "due";
  const showPay = due && training && training.onlinePaymentEnabled;
  const onsitePay = due && training && !training.onlinePaymentEnabled;

  const publicPath = postPath(post.slug, post.type);

  return {
    postId: post.id,
    postSlug: post.slug,
    type: post.type,
    title: post.title,
    body: post.body,
    publishedAt: (post.publishedAt ?? post.createdAt).toISOString(),
    pinned: post.pinned,
    eventDate: params.eventDate?.toISOString() ?? null,
    training: training
      ? {
          sessionId: training.id,
          startsAt: training.startsAt.toISOString(),
          endsAt: training.endsAt?.toISOString() ?? null,
          gatherAt: training.gatherAt?.toISOString() ?? null,
          coachName: training.coachName,
          priceCents: training.priceCents,
          currency: training.currency,
          capacity: training.capacity,
          activeCount,
          registrationEnabled: training.registrationEnabled,
          onlinePaymentEnabled: training.onlinePaymentEnabled,
          status: training.status,
          registrationOpensAt:
            training.registrationOpensAt?.toISOString() ?? null,
          registrationClosesAt:
            training.registrationClosesAt?.toISOString() ?? null,
        }
      : null,
    images: params.gallery,
    imageCount: params.imageCount,
    timeChange: params.timeChange,
    userBadge: isAnnouncement
      ? userRegistration
        ? "Вы записаны"
        : undefined
      : params.userNote,
    userRegistration,
    rental: isAnnouncement ? (params.rental ?? null) : null,
    // В ленте заголовок и строка «Занято» ведут на страницу поста; на /feed/[id] передают linkTitle={false}.
    linkTitle: true,
    actions: {
      canRegister,
      trainingHref:
        !isAnnouncement && params.announcementPostSlug
          ? postPath(params.announcementPostSlug, "training_announcement")
          : undefined,
      registerHref:
        !params.isLoggedIn && training && canRegister
          ? `/login?next=${encodeURIComponent(publicPath)}`
          : undefined,
      payHref: showPay ? `/cabinet/pay/${userRegistration?.id}` : undefined,
      payLabel: training
        ? `Оплатить · ${formatPriceRub(training.priceCents, training.currency)}`
        : "Оплатить",
      externalHref:
        post.type === "race" && meta.externalUrl ? meta.externalUrl : undefined,
      metaExtra: onsitePay ? "Оплата на месте" : undefined,
    },
  };
}

export function deriveCanRegister(
  training: FeedLiveTraining,
  activeCount: number,
  hasUserRegistration: boolean,
): boolean {
  if (hasUserRegistration) return false;
  const gate = isRegistrationOpen({
    now: new Date(),
    sessionStatus: training.status,
    startsAt: new Date(training.startsAt),
    registrationEnabled: training.registrationEnabled,
    registrationOpensAt: training.registrationOpensAt
      ? new Date(training.registrationOpensAt)
      : null,
    registrationClosesAt: training.registrationClosesAt
      ? new Date(training.registrationClosesAt)
      : null,
    activeCount,
    capacity: training.capacity,
    userHasActiveRegistration: false,
  });
  return gate.open;
}

export function liveCardToFeedCardProps(card: FeedLiveCard) {
  return {
    postId: card.postId,
    postSlug: card.postSlug,
    type: card.type,
    title: card.title,
    body: card.body,
    publishedAt: new Date(card.publishedAt),
    pinned: card.pinned,
    eventDate: card.eventDate ? new Date(card.eventDate) : null,
    training: card.training
      ? {
          startsAt: new Date(card.training.startsAt),
          endsAt: card.training.endsAt ? new Date(card.training.endsAt) : null,
          gatherAt: card.training.gatherAt
            ? new Date(card.training.gatherAt)
            : null,
          coachName: card.training.coachName,
          priceCents: card.training.priceCents,
          currency: card.training.currency,
          capacity: card.training.capacity,
          activeCount: card.training.activeCount,
          registrationEnabled: card.training.registrationEnabled,
          onlinePaymentEnabled: card.training.onlinePaymentEnabled,
          status: card.training.status,
        }
      : null,
    images: card.images,
    imageCount: card.imageCount,
    timeChange: card.timeChange,
    userBadge: card.userBadge,
    linkTitle: card.linkTitle,
    metaExtra: card.actions.metaExtra,
  };
}
