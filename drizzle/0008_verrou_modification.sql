ALTER TABLE "codex"."revisions" ADD COLUMN "holder_id" text;--> statement-breakpoint
ALTER TABLE "codex"."revisions" ADD COLUMN "held_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "codex"."revisions" ADD CONSTRAINT "revisions_holder_id_users_id_fk" FOREIGN KEY ("holder_id") REFERENCES "codex"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Reprise (O-12) : chaque révision ouverte en rédaction ou en validation est tenue par son modificateur désigné, sinon
-- par le propriétaire du document, depuis sa création.
UPDATE "codex"."revisions" AS r SET "holder_id" = coalesce(r."modifier_id", d."owner_id"), "held_since" = r."created_at"::timestamptz
  FROM "codex"."documents" AS d WHERE d."id" = r."doc_id" AND r."status" in ('draft', 'in_review');--> statement-breakpoint
CREATE UNIQUE INDEX "revisions_one_open" ON "codex"."revisions" USING btree ("doc_id") WHERE "codex"."revisions"."status" in ('draft', 'in_review', 'approved');--> statement-breakpoint
CREATE INDEX "revisions_holder" ON "codex"."revisions" USING btree ("holder_id") WHERE "codex"."revisions"."holder_id" is not null;--> statement-breakpoint
ALTER TABLE "codex"."revisions" ADD CONSTRAINT "revisions_holder_open" CHECK ("codex"."revisions"."holder_id" is null or "codex"."revisions"."status" in ('draft', 'in_review'));--> statement-breakpoint
ALTER TABLE "codex"."revisions" ADD CONSTRAINT "revisions_holder_since" CHECK (("codex"."revisions"."holder_id" is null) = ("codex"."revisions"."held_since" is null));