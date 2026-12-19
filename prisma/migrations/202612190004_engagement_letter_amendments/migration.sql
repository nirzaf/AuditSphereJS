-- AC-03: a materially amended engagement letter is a new linked immutable version. The earlier
-- letter, its authorization, dispatch and client acceptance evidence remain unchanged history.

ALTER TABLE "CommercialDocument"
  ADD COLUMN "supersedesDocumentId" uuid,
  ADD COLUMN "amendmentReason" varchar(2000);

ALTER TABLE "CommercialDocument"
  ADD CONSTRAINT "CommercialDocument_supersedes_fkey" FOREIGN KEY ("firmId", "supersedesDocumentId")
    REFERENCES "CommercialDocument"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One letter version per quotation was the old rule. Amendments add linked versions for the same
-- quotation, so keep that uniqueness for the other document kinds and only for the letter root;
-- the supersedes link makes the rest of the letter chain linear (one successor per document).
DROP INDEX "CommercialDocument_quotation_kind_key";
CREATE UNIQUE INDEX "CommercialDocument_quotation_kind_key" ON "CommercialDocument"("firmId", "quotationVersionId", "kind") WHERE "kind" <> 'ENGAGEMENT_LETTER';
CREATE UNIQUE INDEX "CommercialDocument_letter_quotation_root_key" ON "CommercialDocument"("firmId", "quotationVersionId") WHERE "kind" = 'ENGAGEMENT_LETTER' AND "supersedesDocumentId" IS NULL;

CREATE UNIQUE INDEX "CommercialDocument_supersedes_key" ON "CommercialDocument"("supersedesDocumentId");

ALTER TABLE "CommercialDocument" ADD CONSTRAINT "CommercialDocument_amendment_check" CHECK (
  ("supersedesDocumentId" IS NULL AND "amendmentReason" IS NULL)
  OR ("supersedesDocumentId" IS NOT NULL AND "amendmentReason" IS NOT NULL
    AND length(btrim("amendmentReason")) BETWEEN 10 AND 2000
    AND "supersedesDocumentId" <> "id")
);