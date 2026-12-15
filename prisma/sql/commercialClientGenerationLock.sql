-- Locks the client's safety state and returns its input generation.
-- @param {String} $1:clientId
-- @param {String} $2:firmId
SELECT "inputGeneration" FROM "Client" WHERE id = $1::uuid AND "firmId" = $2::uuid FOR UPDATE
