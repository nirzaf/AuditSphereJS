BEGIN;
-- Only new matches involving an internal package use this additional gate.
-- The full submitted exposure remains claimed, including any documented residual.
CREATE FUNCTION internal_match_fits(sid uuid, seller uuid, buyer uuid, scode text, bcode text,
  samount numeric, bamount numeric, period_code text, excluding uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  WITH sides(client, code, amount) AS (VALUES (seller, scode, samount), (buyer, bcode, bamount)),
  capacity AS (
    SELECT s.client, s.code, s.amount, sum((l->>'amount')::numeric) AS balance
    FROM sides s JOIN "ComponentPin" c ON c."scopeId" = sid AND c."clientId" = s.client
    JOIN "PinApproval" a ON a."componentId" = c.id
    LEFT JOIN "FinancialPackage" p ON p.id = c."packageId"
    LEFT JOIN "ExternalPack" e ON e.id = c."packId"
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.lines, e.lines)) l
    WHERE (CASE WHEN p.id IS NULL THEN l->>'taxonomyCode' ELSE l->>'destinationCode' END) = s.code
    GROUP BY s.client, s.code, s.amount
  )
  SELECT EXISTS (
    SELECT FROM "ConsolidationScope" g JOIN "PerimeterApproval" a ON a."scopeId" = g.id
    JOIN "ClientReportingPeriod" r ON r.id = g."periodId"
    WHERE g.id = sid AND r."periodCode" = period_code AND internal_perimeter_current(sid, a."acceptanceId")
  ) AND (SELECT count(*) FROM capacity) = 2 AND NOT EXISTS (
    SELECT FROM capacity c WHERE sign(c.balance) <> sign(c.amount) OR abs(c.amount) + (
      SELECT coalesce(sum(abs(CASE WHEN m."sellerClientId" = c.client THEN m."sellerAmount" ELSE m."buyerAmount" END)), 0)
      FROM "IntercompanyMatch" m WHERE m."scopeId" = sid AND NOT m."outsidePerimeterReview" AND m.id IS DISTINCT FROM excluding
      AND ((m."sellerClientId" = c.client AND m."sellerTaxonomyCode" = c.code)
        OR (m."buyerClientId" = c.client AND m."buyerTaxonomyCode" = c.code))
    ) > abs(c.balance)
  );
$$;

CREATE OR REPLACE FUNCTION restrict_internal_matches() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m "IntercompanyMatch";
BEGIN
  IF TG_TABLE_NAME = 'MatchApproval' THEN
    SELECT * INTO STRICT m FROM "IntercompanyMatch" WHERE id = NEW."matchId";
  ELSE
    m := NEW;
  END IF;
  IF NOT m."outsidePerimeterReview" AND EXISTS (SELECT FROM "ComponentPin" WHERE "scopeId" = m."scopeId"
    AND "packageId" IS NOT NULL AND "clientId" IN (m."sellerClientId", m."buyerClientId")) THEN
    PERFORM lock_current_perimeter(m."scopeId");
    IF NOT internal_match_fits(m."scopeId", m."sellerClientId", m."buyerClientId", m."sellerTaxonomyCode",
      m."buyerTaxonomyCode", m."sellerAmount", m."buyerAmount", m."periodCode", m.id)
      THEN RAISE EXCEPTION 'Match exceeds reviewed component exposure'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_internal_match_approval BEFORE INSERT ON "MatchApproval"
  FOR EACH ROW EXECUTE FUNCTION restrict_internal_matches();
COMMIT;
