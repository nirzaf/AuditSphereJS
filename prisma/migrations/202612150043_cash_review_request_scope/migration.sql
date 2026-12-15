BEGIN;
-- A request belongs to one package and its original reviewer. Build the replacement first.
-- Existing collisions abort the transaction for investigation. Never rewrite immutable receipts.
CREATE UNIQUE INDEX "PackageCashReview_packageId_requestId_key" ON "PackageCashReview" ("packageId", "requestId");
DROP INDEX "PackageCashReview_actorId_requestId_key";
COMMIT;
