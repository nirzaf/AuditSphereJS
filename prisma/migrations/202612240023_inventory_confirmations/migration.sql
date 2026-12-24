-- Goods that others hold for the client are confirmed too (CURRENT 4.3.4, docs/parity D-P107). The older rules stay as they are for the other areas.
BEGIN;
ALTER TABLE "NativeManualConfirmationRegistration" DROP CONSTRAINT native_confirmation_registration_area_check;
ALTER TABLE "NativeManualConfirmationRegistration" ADD CONSTRAINT native_confirmation_registration_area_check
 CHECK ("areaCode" IN ('CASH_BANK','INVENTORY','INVESTMENTS','LEGAL','PAYABLES','RECEIVABLES'));
ALTER TABLE "NativeManualConfirmationCase" DROP CONSTRAINT native_confirmation_case_area_check;
ALTER TABLE "NativeManualConfirmationCase" ADD CONSTRAINT native_confirmation_case_area_check
 CHECK ("areaCode" IN ('CASH_BANK','INVENTORY','INVESTMENTS','LEGAL','PAYABLES','RECEIVABLES'));
COMMIT;
