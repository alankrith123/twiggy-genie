ALTER TABLE "cart_items" ADD COLUMN "guests" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "group_hash" text;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "group_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "group_hash" text;--> statement-breakpoint
CREATE INDEX "orders_group" ON "orders" USING btree ("group_hash") WHERE "orders"."group_hash" is not null;--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_group_hash_unique" UNIQUE("group_hash");