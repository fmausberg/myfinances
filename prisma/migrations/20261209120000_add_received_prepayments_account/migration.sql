-- Data migration: adds the standard account "Erhaltene Anzahlungen" (clearing
-- account for income received before its service date) to an existing chart of
-- accounts and to every user who already has the standard accounts. A fresh
-- database gets it from prisma/seed-data instead (templates are still empty here).

INSERT INTO "BookingAccountTemplate" ("id", "code", "name", "description", "type", "isArchived", "isPostable", "allowsCustomChildren", "position", "parentId", "updatedAt")
SELECT gen_random_uuid()::text, 'Erhaltene Anzahlungen', 'Erhaltene Anzahlungen',
       'Geld, das vor dem Leistungsdatum eingegangen ist, z. B. im Voraus erhaltene Miete',
       'LIABILITIES', false, true, false,
       COALESCE((SELECT "position" FROM "BookingAccountTemplate" WHERE "code" = 'Offene Rechnungen'), 0),
       parent."id", now()
FROM "BookingAccountTemplate" AS parent
WHERE parent."code" = 'Kurzfristige Verbindlichkeiten' AND parent."type" = 'LIABILITIES'
ON CONFLICT ("code") DO NOTHING;

-- One account per user below their "Kurzfristige Verbindlichkeiten", unless the
-- user already has it (from the template or as an own account of that name).
INSERT INTO "BookingAccount" ("id", "name", "type", "description", "isArchived", "isPostable", "position", "ownerId", "templateId", "parentId", "updatedAt")
SELECT gen_random_uuid()::text, t."name", t."type", t."description", false, true, t."position", parent."ownerId", t."id", parent."id", now()
FROM "BookingAccountTemplate" AS t
JOIN "BookingAccount" AS parent ON parent."templateId" = t."parentId"
WHERE t."code" = 'Erhaltene Anzahlungen' AND NOT t."isArchived"
  AND NOT EXISTS (
    SELECT 1 FROM "BookingAccount" AS a
    WHERE a."ownerId" = parent."ownerId"
      AND (a."templateId" = t."id" OR (a."type" = t."type" AND lower(trim(a."name")) = lower(t."name")))
  );
