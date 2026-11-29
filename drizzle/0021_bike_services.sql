CREATE TYPE "public"."payment_kind" AS ENUM('training', 'storage', 'rental');--> statement-breakpoint
CREATE TYPE "public"."service_kind" AS ENUM('storage', 'rental');--> statement-breakpoint
CREATE TYPE "public"."service_order_cancel_source" AS ENUM('user', 'admin', 'session_cancelled', 'registration_cancelled');--> statement-breakpoint
CREATE TYPE "public"."service_order_event_kind" AS ENUM('created', 'payment_succeeded', 'cancelled', 'refunded', 'partially_refunded', 'note_changed');--> statement-breakpoint
CREATE TYPE "public"."service_order_source" AS ENUM('self', 'staff');--> statement-breakpoint
CREATE TYPE "public"."service_order_status" AS ENUM('pending', 'active', 'cancelled', 'refunded');--> statement-breakpoint
CREATE TABLE "service_order_events" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"actor_user_id" text,
	"kind" "service_order_event_kind" NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" "service_kind" NOT NULL,
	"status" "service_order_status" DEFAULT 'pending' NOT NULL,
	"period_month" text,
	"period_starts_at" timestamp with time zone,
	"period_ends_at" timestamp with time zone,
	"training_session_id" text,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'RUB' NOT NULL,
	"bike_note" text,
	"refunded_amount_cents" integer DEFAULT 0 NOT NULL,
	"refunded_at" timestamp with time zone,
	"refunded_by" text,
	"source" "service_order_source" DEFAULT 'self' NOT NULL,
	"cancelled_by" "service_order_cancel_source",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_orders_kind_shape_chk" CHECK ((
        "service_orders"."kind" = 'storage'
        AND "service_orders"."period_month" IS NOT NULL
        AND "service_orders"."period_starts_at" IS NOT NULL
        AND "service_orders"."period_ends_at" IS NOT NULL
        AND "service_orders"."training_session_id" IS NULL
      ) OR (
        "service_orders"."kind" = 'rental'
        AND "service_orders"."training_session_id" IS NOT NULL
        AND "service_orders"."period_month" IS NULL
        AND "service_orders"."period_starts_at" IS NULL
        AND "service_orders"."period_ends_at" IS NULL
      ))
);
--> statement-breakpoint
CREATE TABLE "service_tariffs" (
	"kind" "service_kind" PRIMARY KEY NOT NULL,
	"rental_capacity" integer,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "service_tariffs_rental_capacity_chk" CHECK ("service_tariffs"."kind" = 'rental' OR "service_tariffs"."rental_capacity" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "payments" ALTER COLUMN "registration_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "service_order_id" text;--> statement-breakpoint
-- Старые платежи — за тренировки. Default только на время backfill.
ALTER TABLE "payments" ADD COLUMN "kind" "payment_kind" DEFAULT 'training' NOT NULL;--> statement-breakpoint
UPDATE "payments" SET "kind" = 'training';--> statement-breakpoint
ALTER TABLE "payments" ALTER COLUMN "kind" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "refunded_amount_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "service_order_events" ADD CONSTRAINT "service_order_events_order_id_service_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."service_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_order_events" ADD CONSTRAINT "service_order_events_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_training_session_id_training_sessions_id_fk" FOREIGN KEY ("training_session_id") REFERENCES "public"."training_sessions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_refunded_by_user_id_fk" FOREIGN KEY ("refunded_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_tariffs" ADD CONSTRAINT "service_tariffs_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_order_events_order_idx" ON "service_order_events" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "service_orders_session_status_idx" ON "service_orders" USING btree ("training_session_id","status");--> statement-breakpoint
CREATE INDEX "service_orders_user_idx" ON "service_orders" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_orders_user_month_open_uidx" ON "service_orders" USING btree ("user_id","period_month") WHERE "service_orders"."kind" = 'storage' AND "service_orders"."status" IN ('pending', 'active');--> statement-breakpoint
CREATE UNIQUE INDEX "service_orders_user_session_open_uidx" ON "service_orders" USING btree ("user_id","training_session_id") WHERE "service_orders"."kind" = 'rental' AND "service_orders"."status" IN ('pending', 'active');--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_service_order_id_service_orders_id_fk" FOREIGN KEY ("service_order_id") REFERENCES "public"."service_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_service_order_id_unique" UNIQUE("service_order_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_kind_registration_chk" CHECK (("payments"."kind" = 'training') = ("payments"."registration_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_kind_service_order_chk" CHECK (("payments"."kind" <> 'training') = ("payments"."service_order_id" IS NOT NULL));--> statement-breakpoint
-- Тарифы выключены, пока их не включат в админке.
INSERT INTO "service_tariffs" ("kind", "enabled") VALUES ('storage', false), ('rental', false);