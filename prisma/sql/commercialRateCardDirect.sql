-- The latest approved rate card in the currency, matching role and activity case-insensitively.
-- $2 stays uncast, as before the pilot: it takes the char(3) column's type, so the comparison keeps bpchar semantics.
-- @param {String} $1:firmId
-- @param {String} $2:currency
-- @param {String} $3:role
-- @param {String} $4:activity
SELECT id, "ratePerHour" FROM "RateCardVersion"
 WHERE "firmId" = $1::uuid AND status = 'APPROVED' AND currency = $2
   AND upper(role) = upper($3) AND upper(activity) = upper($4)
 ORDER BY version DESC LIMIT 1
