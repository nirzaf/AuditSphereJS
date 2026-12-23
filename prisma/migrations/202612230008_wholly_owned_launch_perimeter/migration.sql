-- R23-D10: the launch method consolidates only wholly owned subsidiaries controlled for the whole period.
-- Internal and translated perimeters already check this; same-currency external packs did not.
-- New approvals only: existing approvals are left as recorded.
CREATE FUNCTION check_wholly_owned_perimeter() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT FROM "ConsolidationScope" s
    JOIN "ClientReportingPeriod" r ON r.id = s."periodId"
    JOIN "ConsolidationMember" m ON m."groupId" = s."groupId"
    WHERE s.id = NEW."scopeId" AND s.method = 'FULLY_OWNED_SAME_CURRENCY'
      AND m."effectiveFrom" <= r."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= r."startDate")
      AND (m."controlMethod" <> 'CONTROLLED' OR m."ownershipPercent" <> 100 OR m."economicInterestPercent" <> 100
        OR m."effectiveFrom" > r."startDate" OR m."effectiveTo" < r."endDate")
  ) THEN RAISE EXCEPTION 'Wholly owned full-period members required'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_wholly_owned_perimeter BEFORE INSERT ON "PerimeterApproval"
  FOR EACH ROW EXECUTE FUNCTION check_wholly_owned_perimeter();
