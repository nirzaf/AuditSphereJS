-- AC-39: approved billable time may lack a captured charge-out rate (for example imported or historical time).
-- The standard-value metric must stay unavailable rather than read as zero. The snapshot columns and the
-- rate-card link become nullable together, and the snapshot guard admits only the all-null unpriced case.

ALTER TABLE "PracticeTimeEntry"
  ALTER COLUMN "hourlyRateSnapshot" DROP NOT NULL,
  ALTER COLUMN "chargeOutValueSnapshot" DROP NOT NULL,
  ALTER COLUMN "rateCardId" DROP NOT NULL;

ALTER TABLE "PracticeTimeEntry"
  DROP CONSTRAINT "PracticeTimeEntry_rate_check",
  DROP CONSTRAINT "PracticeTimeEntry_value_check",
  ADD CONSTRAINT "PracticeTimeEntry_rate_check" CHECK ("hourlyRateSnapshot" IS NULL OR "hourlyRateSnapshot" > 0),
  ADD CONSTRAINT "PracticeTimeEntry_value_check" CHECK ("chargeOutValueSnapshot" IS NULL OR "chargeOutValueSnapshot" >= 0),
  ADD CONSTRAINT "PracticeTimeEntry_rate_snapshot_pair_check" CHECK (
    ("hourlyRateSnapshot" IS NULL) = ("chargeOutValueSnapshot" IS NULL)
    AND ("hourlyRateSnapshot" IS NULL) = ("rateCardId" IS NULL)
  );

CREATE OR REPLACE FUNCTION "guard_practice_time_entry_snapshot"() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    v_rate "PracticeRateCard"%ROWTYPE;
    v_grade "PracticeStaffGradeAssignment"%ROWTYPE;
    v_expected_minor NUMERIC;
    v_scaled NUMERIC;
    v_floor NUMERIC;
    v_fraction NUMERIC;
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
    v_scaled := NEW."hourlyRateSnapshot" * NEW."minutes" * 1000000 / 60;
    v_floor := floor(v_scaled);
    v_fraction := v_scaled - v_floor;
    v_expected_minor := CASE
        WHEN v_fraction > 0.5 OR (v_fraction = 0.5 AND mod(v_floor, 2) = 1) THEN v_floor + 1
        ELSE v_floor
    END;
    IF NEW."chargeOutValueSnapshot" <> v_expected_minor / 1000000 THEN
        RAISE EXCEPTION 'Charge-out snapshot does not match the rate and duration' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
