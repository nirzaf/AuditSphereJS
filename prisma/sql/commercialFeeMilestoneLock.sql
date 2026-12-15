-- Locks the fee agreement's milestone of one kind for the rest of the transaction.
-- @param {String} $1:firmId
-- @param {String} $2:agreementId
-- @param {String} $3:kind
SELECT id FROM "FeeMilestone" WHERE "firmId" = $1::uuid AND "agreementId" = $2::uuid AND kind = $3 FOR UPDATE
