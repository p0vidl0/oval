import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { user } from "./auth-schema";

export const feedPostTypeEnum = pgEnum("feed_post_type", [
  "training_announcement",
  "training_cancelled",
  "training_rescheduled",
  "news",
  "race",
]);

export const feedPostStatusEnum = pgEnum("feed_post_status", [
  "draft",
  "published",
  "unpublished",
]);

export const socialPublishChannelEnum = pgEnum("social_publish_channel", [
  "telegram",
]);

export const socialPublishStatusEnum = pgEnum("social_publish_status", [
  "pending",
  "sent",
  "failed",
  "sending",
]);

export const feedPosts = pgTable(
  "feed_posts",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    type: feedPostTypeEnum("type").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    status: feedPostStatusEnum("status").notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    unpublishedAt: timestamp("unpublished_at", { withTimezone: true }),
    authorUserId: text("author_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    relatedSessionId: text("related_session_id").references(
      () => trainingSessions.id,
      { onDelete: "restrict" },
    ),
    meta: jsonb("meta").$type<Record<string, unknown>>().default({}),
    publishToTelegram: boolean("publish_to_telegram").notNull().default(false),
    publishToMax: boolean("publish_to_max").notNull().default(false),
    pinned: boolean("pinned").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("feed_posts_status_published_at_idx").on(
      table.status,
      table.publishedAt,
    ),
    index("feed_posts_type_idx").on(table.type),
    index("feed_posts_related_session_idx").on(table.relatedSessionId),
    uniqueIndex("feed_posts_session_announcement_uidx")
      .on(table.relatedSessionId)
      .where(sql`${table.type} = 'training_announcement'`),
    uniqueIndex("feed_posts_slug_uidx").on(table.slug),
  ],
);

export const feedPostSocialPublishes = pgTable(
  "feed_post_social_publishes",
  {
    id: text("id").primaryKey(),
    feedPostId: text("feed_post_id")
      .notNull()
      .references(() => feedPosts.id, { onDelete: "restrict" }),
    channel: socialPublishChannelEnum("channel").notNull(),
    status: socialPublishStatusEnum("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    externalId: text("external_id"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("feed_post_social_publishes_post_channel_uidx").on(
      table.feedPostId,
      table.channel,
    ),
    index("feed_post_social_publishes_status_idx").on(table.status),
  ],
);

export const trainingSessionStatusEnum = pgEnum("training_session_status", [
  "scheduled",
  "cancelled",
]);

export const trainingSessions = pgTable(
  "training_sessions",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    priceCents: integer("price_cents").notNull().default(0),
    currency: text("currency").notNull().default("RUB"),
    capacity: integer("capacity").default(25),
    registrationOpensAt: timestamp("registration_opens_at", {
      withTimezone: true,
    }),
    registrationClosesAt: timestamp("registration_closes_at", {
      withTimezone: true,
    }),
    status: trainingSessionStatusEnum("status").notNull().default("scheduled"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancellationReason: text("cancellation_reason"),
    registrationEnabled: boolean("registration_enabled")
      .notNull()
      .default(true),
    onlinePaymentEnabled: boolean("online_payment_enabled")
      .notNull()
      .default(true),
    gatherAt: timestamp("gather_at", { withTimezone: true }),
    coachName: text("coach_name"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("training_sessions_starts_at_idx").on(table.startsAt)],
);

/** Участие: `active` держит место, `cancelled` — запись закрыта. */
export const registrationStatusEnum = pgEnum("registration_status", [
  "active",
  "cancelled",
]);

/** Кто снял запись (для `status = cancelled`). */
export const registrationCancelSourceEnum = pgEnum(
  "registration_cancel_source",
  ["user", "admin", "session_cancelled", "transferred"],
);

/** Деньги по записи, независимо от участия (`lib/domain/registration/types.ts`). */
export const registrationPaymentStateEnum = pgEnum(
  "registration_payment_state",
  ["free", "due", "paid", "refunded", "moved"],
);

/** Посещение: третья ось записи, независимая от участия и денег. */
export const registrationAttendanceEnum = pgEnum("registration_attendance", [
  "unknown",
  "attended",
  "no_show",
  "excused",
]);

/** Кто создал запись: сам участник или тренер («пришёл без записи»). */
export const registrationSourceEnum = pgEnum("registration_source", [
  "self",
  "coach",
]);

export const registrations = pgTable(
  "registrations",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    trainingSessionId: text("training_session_id")
      .notNull()
      .references(() => trainingSessions.id, { onDelete: "restrict" }),
    status: registrationStatusEnum("status").notNull().default("active"),
    paymentState: registrationPaymentStateEnum("payment_state").notNull(),
    cancelledBy: registrationCancelSourceEnum("cancelled_by"),
    transferredFromRegistrationId: text("transferred_from_registration_id"),
    attendance: registrationAttendanceEnum("attendance")
      .notNull()
      .default("unknown"),
    attendanceMarkedAt: timestamp("attendance_marked_at", {
      withTimezone: true,
    }),
    attendanceMarkedBy: text("attendance_marked_by").references(() => user.id, {
      onDelete: "set null",
    }),
    source: registrationSourceEnum("source").notNull().default("self"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("registrations_session_idx").on(table.trainingSessionId),
    index("registrations_user_idx").on(table.userId),
    // Одна активная запись на (user, session); закрытые остаются в истории.
    uniqueIndex("registrations_user_session_active_uidx")
      .on(table.userId, table.trainingSessionId)
      .where(sql`${table.status} = 'active'`),
  ],
);

/** Хранение своего велосипеда или аренда велосипеда клуба. */
export const serviceKindEnum = pgEnum("service_kind", ["storage", "rental"]);

/** Заказ услуги: `pending` ждёт оплаты, `active` оплачен и действует. */
export const serviceOrderStatusEnum = pgEnum("service_order_status", [
  "pending",
  "active",
  "cancelled",
  "refunded",
]);

/** Кто создал заказ: участник или тренер. */
export const serviceOrderSourceEnum = pgEnum("service_order_source", [
  "self",
  "staff",
]);

/** Кто закрыл заказ (`status = cancelled`). */
export const serviceOrderCancelSourceEnum = pgEnum(
  "service_order_cancel_source",
  ["user", "admin", "session_cancelled", "registration_cancelled"],
);

export const serviceOrderEventKindEnum = pgEnum("service_order_event_kind", [
  "created",
  "payment_succeeded",
  "cancelled",
  "refunded",
  "partially_refunded",
]);

/**
 * Одна строка на вид услуги. Цен здесь нет: они в
 * `BIKE_STORAGE_PRICE_RUB` и `BIKE_RENTAL_PRICE_RUB`.
 */
export const serviceTariffs = pgTable(
  "service_tariffs",
  {
    kind: serviceKindEnum("kind").primaryKey(),
    /** Только `rental`. `null` — без лимита мест на тренировку. */
    rentalCapacity: integer("rental_capacity"),
    enabled: boolean("enabled").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    updatedBy: text("updated_by").references(() => user.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    check(
      "service_tariffs_rental_capacity_chk",
      sql`${table.kind} = 'rental' OR ${table.rentalCapacity} IS NULL`,
    ),
  ],
);

/** Заказ хранения или аренды. Закрытие — статус, строку не удаляем. */
export const serviceOrders = pgTable(
  "service_orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    kind: serviceKindEnum("kind").notNull(),
    status: serviceOrderStatusEnum("status").notNull().default("pending"),
    /** `YYYY-MM` по календарю клуба. Только хранение. */
    periodMonth: text("period_month"),
    periodStartsAt: timestamp("period_starts_at", { withTimezone: true }),
    periodEndsAt: timestamp("period_ends_at", { withTimezone: true }),
    trainingSessionId: text("training_session_id").references(
      () => trainingSessions.id,
      { onDelete: "restrict" },
    ),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("RUB"),
    refundedAmountCents: integer("refunded_amount_cents").notNull().default(0),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),
    refundedBy: text("refunded_by").references(() => user.id, {
      onDelete: "set null",
    }),
    source: serviceOrderSourceEnum("source").notNull().default("self"),
    cancelledBy: serviceOrderCancelSourceEnum("cancelled_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    check(
      "service_orders_kind_shape_chk",
      sql`(
        ${table.kind} = 'storage'
        AND ${table.periodMonth} IS NOT NULL
        AND ${table.periodStartsAt} IS NOT NULL
        AND ${table.periodEndsAt} IS NOT NULL
        AND ${table.trainingSessionId} IS NULL
      ) OR (
        ${table.kind} = 'rental'
        AND ${table.trainingSessionId} IS NOT NULL
        AND ${table.periodMonth} IS NULL
        AND ${table.periodStartsAt} IS NULL
        AND ${table.periodEndsAt} IS NULL
      )`,
    ),
    index("service_orders_session_status_idx").on(
      table.trainingSessionId,
      table.status,
    ),
    index("service_orders_user_idx").on(table.userId),
    uniqueIndex("service_orders_user_month_open_uidx")
      .on(table.userId, table.periodMonth)
      .where(
        sql`${table.kind} = 'storage' AND ${table.status} IN ('pending', 'active')`,
      ),
    uniqueIndex("service_orders_user_session_open_uidx")
      .on(table.userId, table.trainingSessionId)
      .where(
        sql`${table.kind} = 'rental' AND ${table.status} IN ('pending', 'active')`,
      ),
  ],
);

/** Журнал заказа услуги. Пишется в той же транзакции, что и изменение. */
export const serviceOrderEvents = pgTable(
  "service_order_events",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => serviceOrders.id, { onDelete: "restrict" }),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    kind: serviceOrderEventKindEnum("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("service_order_events_order_idx").on(table.orderId, table.createdAt),
  ],
);

export const paymentStatusEnum = pgEnum("payment_status", [
  "pending",
  "succeeded",
  "failed",
  "cancelled",
]);

/**
 * Способ оплаты: онлайн через провайдера, наличные или перевод тренеру
 * («Оплачено» в админке), перенос с другой тренировки.
 */
export const paymentMethodEnum = pgEnum("payment_method", [
  "online",
  "cash",
  "bank_transfer",
  "moved",
]);

/** За что платёж: тренировка или услуга. Ровно одна ссылка, по `kind`. */
export const paymentKindEnum = pgEnum("payment_kind", [
  "training",
  "storage",
  "rental",
]);

export const payments = pgTable(
  "payments",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    registrationId: text("registration_id")
      .references(() => registrations.id, { onDelete: "restrict" })
      .unique(),
    serviceOrderId: text("service_order_id")
      .references(() => serviceOrders.id, { onDelete: "restrict" })
      .unique(),
    kind: paymentKindEnum("kind").notNull(),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("RUB"),
    status: paymentStatusEnum("status").notNull().default("pending"),
    provider: text("provider").notNull(),
    method: paymentMethodEnum("method").notNull().default("online"),
    externalId: text("external_id"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    refundedAmountCents: integer("refunded_amount_cents").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("payments_user_idx").on(table.userId),
    index("payments_status_idx").on(table.status),
    index("payments_external_id_idx").on(table.externalId),
    check(
      "payments_kind_registration_chk",
      sql`(${table.kind} = 'training') = (${table.registrationId} IS NOT NULL)`,
    ),
    check(
      "payments_kind_service_order_chk",
      sql`(${table.kind} <> 'training') = (${table.serviceOrderId} IS NOT NULL)`,
    ),
  ],
);

export const postImages = pgTable(
  "post_images",
  {
    id: text("id").primaryKey(),
    postId: text("post_id")
      .notNull()
      .references(() => feedPosts.id, { onDelete: "restrict" }),
    storageKey: text("storage_key").notNull(),
    alt: text("alt").notNull().default(""),
    sortOrder: integer("sort_order").notNull().default(0),
    /** Фото снято с поста; строку и файл не удаляем. */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("post_images_post_id_idx").on(table.postId),
    index("post_images_storage_key_idx").on(table.storageKey),
  ],
);

export const paymentWebhookDeliveries = pgTable(
  "payment_webhook_deliveries",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull(),
    paymentId: text("payment_id").references(() => payments.id, {
      onDelete: "set null",
    }),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("payment_webhook_deliveries_provider_idx").on(table.provider),
  ],
);

export const trainingSessionEventKindEnum = pgEnum(
  "training_session_event_kind",
  ["created", "updated", "rescheduled", "cancelled"],
);

/** Журнал изменений тренировки (независимо от того, опубликован ли пост). */
export const trainingSessionEvents = pgTable(
  "training_session_events",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => trainingSessions.id, { onDelete: "restrict" }),
    kind: trainingSessionEventKindEnum("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().default({}),
    postId: text("post_id").references(() => feedPosts.id, {
      onDelete: "set null",
    }),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("training_session_events_session_idx").on(
      table.sessionId,
      table.createdAt,
    ),
  ],
);

export const registrationEventKindEnum = pgEnum("registration_event_kind", [
  "created",
  "cancelled",
  "payment_succeeded",
  "refunded",
  "transferred_out",
  "transferred_in",
  "released",
  "merged",
  "attendance_marked",
]);

/** Журнал по записи: кто и когда записал, снял, отметил оплату, вернул деньги. */
export const registrationEvents = pgTable(
  "registration_events",
  {
    id: text("id").primaryKey(),
    registrationId: text("registration_id")
      .notNull()
      .references(() => registrations.id, { onDelete: "restrict" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => trainingSessions.id, { onDelete: "restrict" }),
    kind: registrationEventKindEnum("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().default({}),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("registration_events_registration_idx").on(
      table.registrationId,
      table.createdAt,
    ),
    index("registration_events_session_idx").on(
      table.sessionId,
      table.createdAt,
    ),
  ],
);

export type AnalyticsEventProps = {
  postId?: string;
  sessionId?: string;
  registrationId?: string;
  paymentId?: string;
  amountCents?: number;
  authMethod?: string;
};

/** First-party и server-side события для admin /admin/analytics. */
export const analyticsEvents = pgTable(
  "analytics_events",
  {
    id: text("id").primaryKey(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    name: text("name").notNull(),
    source: text("source").notNull(),
    visitorId: text("visitor_id"),
    path: text("path"),
    referrer: text("referrer"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    utmContent: text("utm_content"),
    utmTerm: text("utm_term"),
    isMiniApp: boolean("is_mini_app"),
    deviceClass: text("device_class").notNull().default("unknown"),
    props: jsonb("props").$type<AnalyticsEventProps>().default({}),
  },
  (table) => [
    index("analytics_events_occurred_at_idx").on(table.occurredAt),
    index("analytics_events_name_occurred_at_idx").on(
      table.name,
      table.occurredAt,
    ),
    index("analytics_events_path_occurred_at_idx").on(
      table.path,
      table.occurredAt,
    ),
  ],
);

export const userMergeKindEnum = pgEnum("user_merge_kind", [
  "self_link",
  "super_admin",
]);

export type UserMergeSnapshot = {
  sourceEmail?: string | null;
  movedAccountIds?: string[];
  movedRegistrationIds?: string[];
  movedPaymentIds?: string[];
  cancelledRegistrationIds?: string[];
};

/** Журнал склейки пользователей (источник помечен deleted_at). */
export const userMerges = pgTable(
  "user_merges",
  {
    id: text("id").primaryKey(),
    sourceUserId: text("source_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    targetUserId: text("target_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    performedByUserId: text("performed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    kind: userMergeKindEnum("kind").notNull(),
    snapshot: jsonb("snapshot").$type<UserMergeSnapshot>().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("user_merges_source_user_idx").on(table.sourceUserId),
    index("user_merges_target_user_idx").on(table.targetUserId),
    index("user_merges_created_at_idx").on(table.createdAt),
  ],
);

/** Пользовательские настройки; одна строка на user. Нет строки — дефолты приложения. */
export const userSettings = pgTable("user_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "restrict" }),
  bikeRentalOfferEnabled: boolean("bike_rental_offer_enabled")
    .notNull()
    .default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

/** Audit of OTP emails sent via SMTP (rate-limit / quota protection). */
export const emailOtpSendLog = pgTable(
  "email_otp_send_log",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("email_otp_send_log_email_sent_at_idx").on(table.email, table.sentAt),
    index("email_otp_send_log_sent_at_idx").on(table.sentAt),
  ],
);
