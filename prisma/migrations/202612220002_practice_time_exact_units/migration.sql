-- Keep the existing immutable, scoped rate snapshot guard. Only compare its arithmetic in exact
-- micro-units to match T140 and the half-to-even money policy. Do not rewrite retained financial history.

CREATE OR REPLACE FUNCTION "guard_practice_time_entry_snapshot"() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    v_rate "PracticeRateCard"%ROWTYPE;
    v_grade "PracticeStaffGradeAssignment"%ROWTYPE;
    v_expected_minor NUMERIC;
    v_weighted_minor NUMERIC;
    v_floor_minor NUMERIC;
    v_remaining_minor NUMERIC;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'Practice time-value entries are immutable; append a correction record' USING ERRCODE = '55000';
    END IF;
    SELECT * INTO v_grade FROM "PracticeStaffGradeAssignment"
    WHERE "firmId" = NEW."firmId" AND "id" = NEW."gradeAssignmentId" AND "userId" = NEW."staffUserId"
      AND "grade" = NEW."grade" AND "effectiveFrom" <= NEW."workDate"
      AND ("effectiveTo" IS NULL OR "effectiveTo" > NEW."workDate");
    IF NOT FOUND THEN RAISE EXCEPTION 'No matching active staff grade exists for this work date' USING ERRCODE = '23514'; END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "Membership" m WHERE m."userId" = NEW."staffUserId" AND m."firmId" = NEW."firmId"
          AND m."clientId" = NEW."clientId" AND m."engagementId" = NEW."engagementId"
    ) THEN RAISE EXCEPTION 'Staff member is not assigned to this engagement' USING ERRCODE = '23514'; END IF;
    -- An approved time entry may have no captured charge-out rate: it then carries no rate card, no
    -- hourly rate snapshot and no charge-out snapshot. Read models report the standard value unavailable.
    IF NEW."hourlyRateSnapshot" IS NULL THEN
        IF NEW."rateCardId" IS NOT NULL OR NEW."chargeOutValueSnapshot" IS NOT NULL THEN
            RAISE EXCEPTION 'An unpriced time entry cannot carry a rate card or charge-out snapshot' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;
    SELECT * INTO v_rate FROM "PracticeRateCard"
    WHERE "firmId" = NEW."firmId" AND "id" = NEW."rateCardId" AND "grade" = NEW."grade"
      AND "currency" = NEW."currency" AND "effectiveFrom" <= NEW."workDate"
      AND ("effectiveTo" IS NULL OR "effectiveTo" > NEW."workDate");
    IF NOT FOUND OR NEW."hourlyRateSnapshot" <> v_rate."hourlyRate" THEN
        RAISE EXCEPTION 'No matching effective charge-out rate exists for this work date' USING ERRCODE = '23514';
    END IF;
    -- Both stored amounts have scale six. Use an exact quotient and remainder and compare in
    -- integer micro-units; numeric division can reduce result scale for large amounts.
    v_weighted_minor := NEW."hourlyRateSnapshot" * 1000000 * NEW."minutes";
    v_floor_minor := div(v_weighted_minor, 60);
    v_remaining_minor := mod(v_weighted_minor, 60);
    v_expected_minor := CASE
        WHEN v_remaining_minor > 30 OR (v_remaining_minor = 30 AND mod(v_floor_minor, 2) = 1) THEN v_floor_minor + 1
        ELSE v_floor_minor
    END;
    IF NEW."chargeOutValueSnapshot" * 1000000 <> v_expected_minor THEN
        RAISE EXCEPTION 'Charge-out snapshot does not match the rate and duration' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
