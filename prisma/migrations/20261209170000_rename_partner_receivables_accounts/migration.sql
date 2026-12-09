-- Data migration: the standard accounts for receivables and liabilities towards
-- partners cover companies as well (e.g. travel expenses owed by the employer).
-- Templates are renamed together with their code (the app derives the code from
-- the name). User accounts follow only where the user kept the standard name or
-- description. A fresh database gets the new names from prisma/seed-data.

UPDATE "BookingAccount" AS a
SET "name" = 'Forderungen gegenüber Personen und Unternehmen', "updatedAt" = now()
FROM "BookingAccountTemplate" AS t
WHERE a."templateId" = t."id" AND t."code" = 'Forderungen gegenüber Personen' AND a."name" = 'Forderungen gegenüber Personen';

UPDATE "BookingAccount" AS a
SET "description" = 'Ausgelegtes Geld, Erstattungen z. B. vom Arbeitgeber; Person oder Unternehmen als Partner an der Buchungszeile', "updatedAt" = now()
FROM "BookingAccountTemplate" AS t
WHERE a."templateId" = t."id" AND t."code" = 'Forderungen gegenüber Personen'
  AND a."description" = 'Ausgelegtes Geld; Person als Partner an der Buchungszeile';

UPDATE "BookingAccount" AS a
SET "name" = 'Verbindlichkeiten gegenüber Personen und Unternehmen', "updatedAt" = now()
FROM "BookingAccountTemplate" AS t
WHERE a."templateId" = t."id" AND t."code" = 'Verbindlichkeiten gegenüber Personen' AND a."name" = 'Verbindlichkeiten gegenüber Personen';

UPDATE "BookingAccount" AS a
SET "description" = 'Person oder Unternehmen als Partner an der Buchungszeile', "updatedAt" = now()
FROM "BookingAccountTemplate" AS t
WHERE a."templateId" = t."id" AND t."code" = 'Verbindlichkeiten gegenüber Personen'
  AND a."description" = 'Person als Partner an der Buchungszeile';

UPDATE "BookingAccountTemplate"
SET "code" = 'Forderungen gegenüber Personen und Unternehmen', "name" = 'Forderungen gegenüber Personen und Unternehmen',
    "description" = 'Ausgelegtes Geld, Erstattungen z. B. vom Arbeitgeber; Person oder Unternehmen als Partner an der Buchungszeile', "updatedAt" = now()
WHERE "code" = 'Forderungen gegenüber Personen'
  AND NOT EXISTS (SELECT 1 FROM "BookingAccountTemplate" WHERE "code" = 'Forderungen gegenüber Personen und Unternehmen');

UPDATE "BookingAccountTemplate"
SET "code" = 'Verbindlichkeiten gegenüber Personen und Unternehmen', "name" = 'Verbindlichkeiten gegenüber Personen und Unternehmen',
    "description" = 'Person oder Unternehmen als Partner an der Buchungszeile', "updatedAt" = now()
WHERE "code" = 'Verbindlichkeiten gegenüber Personen'
  AND NOT EXISTS (SELECT 1 FROM "BookingAccountTemplate" WHERE "code" = 'Verbindlichkeiten gegenüber Personen und Unternehmen');
