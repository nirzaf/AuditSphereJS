-- The package worker's comparativeSource now reads approved restatements and opening bridges to
-- refuse superseded or unexplained comparatives. These tables were granted only to the API and
-- report roles in 202612180198; extend the least-privilege read grant to auditsphere_worker.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_worker') THEN
    GRANT SELECT ON
      "ClientPeriodRestatement",
      "ClientPeriodRestatementApproval",
      "ClientPeriodRollforwardReceipt"
      TO auditsphere_worker;
  END IF;
END $$;
