-- Clients whose legal name, or whose registration and jurisdiction together, match the identity (at most two).
-- @param {String} $1:firmId
-- @param {String} $2:legalName
-- @param {String} $3:registration? A null registration matches on legal name alone.
-- @param {String} $4:jurisdiction? A null jurisdiction matches on legal name alone.
SELECT id, COALESCE("legalName", name) AS "legalName", "registrationNumber", jurisdiction, "commercialStatus", "inputGeneration"
FROM "Client"
WHERE "firmId" = $1::uuid AND (upper(COALESCE("legalName", name)) = upper($2::text) OR
  ($3::text IS NOT NULL AND $4::text IS NOT NULL AND "registrationNumber" IS NOT NULL AND jurisdiction IS NOT NULL AND
   upper("registrationNumber") = upper($3::text) AND upper(jurisdiction) = upper($4::text)))
ORDER BY id LIMIT 2
