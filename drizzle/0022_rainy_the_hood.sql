ALTER TABLE "service_order_events" ALTER COLUMN "kind" SET DATA TYPE text;--> statement-breakpoint
DELETE FROM "service_order_events" WHERE "kind" = 'note_changed';--> statement-breakpoint
DROP TYPE "public"."service_order_event_kind";--> statement-breakpoint
CREATE TYPE "public"."service_order_event_kind" AS ENUM('created', 'payment_succeeded', 'cancelled', 'refunded', 'partially_refunded');--> statement-breakpoint
ALTER TABLE "service_order_events" ALTER COLUMN "kind" SET DATA TYPE "public"."service_order_event_kind" USING "kind"::"public"."service_order_event_kind";--> statement-breakpoint
ALTER TABLE "service_orders" DROP COLUMN "bike_note";