-- The source catalog (källkatalog) moves out of the in-repo arrays into
-- `catalog_entry`, so a distributable bundle can own catalog rows at the same
-- grain the `recipe` overlay gave recipes.
--
-- The repo stays the source of truth for BUILTIN content. The seed below is a
-- point-in-time snapshot of src/lib/source-catalog/{feeds,crawls,datasets}.ts;
-- from here on `syncBuiltinCatalogEntries` (run by `bun run db:migrate`, see
-- src/lib/db/migrate.ts) reconciles the arrays into this table on every deploy,
-- so adding a catalog entry stays a one-line array edit.
--
-- Provider CODE is never catalog content: `provider_id` only names a
-- code-registered DatasetProvider (src/lib/source-catalog/providers/).
CREATE TABLE "catalog_entry" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"position" integer NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"description" text NOT NULL,
	"sectors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"authority" text,
	"feed_url" text,
	"seed_url" text,
	"crawl_type" text,
	"depth" integer,
	"crawl_scope" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider_id" text,
	CONSTRAINT "catalog_entry_kind_fields" CHECK (CASE "catalog_entry"."kind"
        WHEN 'feed' THEN "catalog_entry"."feed_url" IS NOT NULL
        WHEN 'crawl' THEN "catalog_entry"."seed_url" IS NOT NULL AND "catalog_entry"."crawl_type" IS NOT NULL AND "catalog_entry"."depth" IS NOT NULL AND "catalog_entry"."crawl_scope" IS NOT NULL
        WHEN 'dataset' THEN "catalog_entry"."provider_id" IS NOT NULL
        ELSE false END)
);
--> statement-breakpoint
CREATE INDEX "catalog_entry_kind_idx" ON "catalog_entry" USING btree ("kind");
--> statement-breakpoint
INSERT INTO "catalog_entry"
	("id", "kind", "position", "provider", "label", "description", "sectors", "authority", "feed_url", "seed_url", "crawl_type", "depth", "crawl_scope", "provider_id")
VALUES
	('riksdagen-sfs', 'feed', 0, 'Riksdagen', 'Riksdagen – Författningar (SFS)', 'Lagar och förordningar i Svensk författningssamling, senaste först.', '["nationell"]'::jsonb, 'contractual_or_legal', 'https://data.riksdagen.se/dokumentlista/?doktyp=sfs&sort=datum&sortorder=desc&utformat=rss&sz=200', NULL, NULL, NULL, NULL, NULL),
	('riksdagen-prop', 'feed', 1, 'Riksdagen', 'Riksdagen – Propositioner', 'Regeringens propositioner till riksdagen.', '["nationell"]'::jsonb, 'approved', 'https://data.riksdagen.se/dokumentlista/?doktyp=prop&sort=datum&sortorder=desc&utformat=rss&sz=200', NULL, NULL, NULL, NULL, NULL),
	('riksdagen-bet', 'feed', 2, 'Riksdagen', 'Riksdagen – Betänkanden', 'Utskottens betänkanden.', '["nationell"]'::jsonb, 'approved', 'https://data.riksdagen.se/dokumentlista/?doktyp=bet&sort=datum&sortorder=desc&utformat=rss&sz=200', NULL, NULL, NULL, NULL, NULL),
	('riksdagen-mot', 'feed', 3, 'Riksdagen', 'Riksdagen – Motioner', 'Motioner från riksdagens ledamöter.', '["nationell"]'::jsonb, 'reviewed', 'https://data.riksdagen.se/dokumentlista/?doktyp=mot&sort=datum&sortorder=desc&utformat=rss&sz=200', NULL, NULL, NULL, NULL, NULL),
	('riksdagen-rskr', 'feed', 4, 'Riksdagen', 'Riksdagen – Riksdagsskrivelser', 'Riksdagens skrivelser till regeringen.', '["nationell"]'::jsonb, 'approved', 'https://data.riksdagen.se/dokumentlista/?doktyp=rskr&sort=datum&sortorder=desc&utformat=rss&sz=200', NULL, NULL, NULL, NULL, NULL),
	('riksdagen-sou', 'feed', 5, 'Riksdagen', 'Riksdagen – Statens offentliga utredningar (SOU)', 'Betänkanden i serien Statens offentliga utredningar.', '["nationell"]'::jsonb, 'approved', 'https://data.riksdagen.se/dokumentlista/?doktyp=sou&sort=datum&sortorder=desc&utformat=rss&sz=200', NULL, NULL, NULL, NULL, NULL),
	('riksdagen-ds', 'feed', 6, 'Riksdagen', 'Riksdagen – Departementsserien (Ds)', 'Utredningar och förslag i departementsserien.', '["nationell"]'::jsonb, 'approved', 'https://data.riksdagen.se/dokumentlista/?doktyp=ds&sort=datum&sortorder=desc&utformat=rss&sz=200', NULL, NULL, NULL, NULL, NULL),
	('riksdagen-kom', 'feed', 7, 'Riksdagen', 'Riksdagen – EU-förslag (KOM)', 'EU-kommissionens förslag (KOM-dokument).', '["nationell"]'::jsonb, 'reviewed', 'https://data.riksdagen.se/dokumentlista/?doktyp=kom&sort=datum&sortorder=desc&utformat=rss&sz=200', NULL, NULL, NULL, NULL, NULL),
	('skr-press', 'feed', 8, 'SKR', 'SKR – Pressmeddelanden och debattartiklar', 'Pressmeddelanden och debattartiklar från Sveriges Kommuner och Regioner (SKR:s enda publika RSS-flöde, hittas via autoupptäckt från skr.se).', '["kommun"]'::jsonb, NULL, 'https://skr.se/', NULL, NULL, NULL, NULL, NULL),
	('boverket-pbl-kunskapsbanken', 'crawl', 9, 'Boverket', 'Boverket – PBL kunskapsbanken', 'Boverkets handbok till plan- och bygglagen: vägledning om planering, lov, byggande och tillsyn.', '["bygg","kommun"]'::jsonb, NULL, NULL, 'https://www.boverket.se/sv/PBL-kunskapsbanken/', 'crawl', 4, 'path_prefix', NULL),
	('boverket-byggregler', 'crawl', 10, 'Boverket', 'Boverket – Regler om byggande (BBR)', 'Boverkets byggregler och byggregelsystemet: föreskrifter och allmänna råd om tekniska egenskapskrav.', '["bygg","kommun"]'::jsonb, NULL, NULL, 'https://www.boverket.se/sv/PBL-kunskapsbanken/regler-om-byggande/', 'crawl', 4, 'path_prefix', NULL),
	('skolverket-undervisning', 'crawl', 11, 'Skolverket', 'Skolverket – Läroplaner och kursplaner', 'Skolverkets styrdokument per skolform: läroplaner, kurs- och ämnesplaner, timplaner och yrkespaket.', '["utbildning"]'::jsonb, NULL, NULL, 'https://www.skolverket.se/undervisning', 'crawl', 4, 'path_prefix', NULL),
	('kolada-kpi', 'dataset', 12, 'Kolada (RKA)', 'Kolada – Nyckeltal för kommuner och regioner', 'KPI:er från Kolada för valda kommuner och nyckeltalsgrupper, hämtas på schema och blir SQL-frågbara dataset i kunskapsytan.', '["kommun"]'::jsonb, NULL, NULL, NULL, NULL, NULL, NULL, 'kolada'),
	('scb-statistikdatabasen', 'dataset', 13, 'SCB', 'SCB – Statistikdatabasen', 'Valda tabeller ur SCB:s statistikdatabas (befolkning, arbetsmarknad, ekonomi m.m.), valfritt avgränsade till kommuner, hämtas på schema och blir SQL-frågbara dataset i kunskapsytan.', '["nationell","kommun"]'::jsonb, NULL, NULL, NULL, NULL, NULL, NULL, 'scb'),
	('socialstyrelsen-statistikdatabasen', 'dataset', 14, 'Socialstyrelsen', 'Socialstyrelsen – Statistikdatabasen', 'Ett ämnesområde ur Socialstyrelsens statistikdatabas (dödsorsaker, läkemedel, diagnoser m.m.) med valfria dimensionsfilter, hämtas på schema och blir ett SQL-frågbart dataset i kunskapsytan.', '["nationell"]'::jsonb, NULL, NULL, NULL, NULL, NULL, NULL, 'socialstyrelsen');
