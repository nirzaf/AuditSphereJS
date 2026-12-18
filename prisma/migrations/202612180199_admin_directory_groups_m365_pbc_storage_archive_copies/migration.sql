-- Slice 9: Administration directory & managed groups, M365 operations / mail evidence /
-- secondary archive resource, PBC storage commands, and records archive copy operations.

CREATE TABLE "M365ManagedGroup" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "groupObjectId" UUID NOT NULL,
  "displayName" VARCHAR(200) NOT NULL,
  "purpose" VARCHAR(300) NOT NULL,
  "reason" VARCHAR(1000) NOT NULL,
  "approvedByUserId" UUID NOT NULL,
  "approvedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "M365ManagedGroup_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "m365_mg_firm_fk" FOREIGN KEY ("firmId")
    REFERENCES "Firm"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "m365_mg_scope_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "m365_mg_obj_key" UNIQUE ("firmId", "groupObjectId")
);

CREATE TRIGGER "m365_mg_immutable"
  BEFORE UPDATE OR DELETE ON "M365ManagedGroup"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "M365ManagedGroupRetirement" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "managedGroupId" UUID NOT NULL,
  "reason" VARCHAR(1000) NOT NULL,
  "retiredByUserId" UUID NOT NULL,
  "retiredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "M365ManagedGroupRetirement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "m365_mgr_group_fk" FOREIGN KEY ("firmId", "managedGroupId")
    REFERENCES "M365ManagedGroup"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "m365_mgr_once_key" UNIQUE ("firmId", "managedGroupId")
);

CREATE TRIGGER "m365_mgr_immutable"
  BEFORE UPDATE OR DELETE ON "M365ManagedGroupRetirement"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "M365ExternalOperation" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "kind" VARCHAR(64) NOT NULL,
  "state" VARCHAR(32) NOT NULL,
  "tenantId" UUID NOT NULL,
  "target" VARCHAR(320) NOT NULL,
  "objectId" UUID,
  "role" VARCHAR(64),
  "scopeKind" VARCHAR(32),
  "clientId" UUID,
  "engagementId" UUID,
  "managedGroupId" UUID,
  "reason" VARCHAR(1000) NOT NULL,
  "requestedByUserId" UUID NOT NULL,
  "idempotencyKey" VARCHAR(128),
  "correlationId" VARCHAR(128),
  "reconciliation" VARCHAR(1000),
  "boundUserId" UUID,
  "roleGrantId" UUID,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "M365ExternalOperation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "m365_ext_op_firm_fk" FOREIGN KEY ("firmId")
    REFERENCES "Firm"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "m365_ext_op_idem_key" UNIQUE ("firmId", "idempotencyKey")
);

CREATE INDEX "m365_ext_op_firm_idx"
  ON "M365ExternalOperation"("firmId", "createdAt");

CREATE TRIGGER "m365_ext_op_immutable"
  BEFORE UPDATE OR DELETE ON "M365ExternalOperation"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "M365MailAuthorizationEvidence" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "payloadSha256" CHAR(64) NOT NULL,
  "detachedCmsSha256" CHAR(64) NOT NULL,
  "attestationSha256" CHAR(64) NOT NULL,
  "payloadByteCount" INTEGER NOT NULL,
  "cmsByteCount" INTEGER NOT NULL,
  "status" VARCHAR(40) NOT NULL,
  "enrolledByUserId" UUID NOT NULL,
  "enrolledAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "M365MailAuthorizationEvidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "m365_mail_ev_firm_fk" FOREIGN KEY ("firmId")
    REFERENCES "Firm"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "m365_mail_ev_bounds_chk" CHECK ("payloadByteCount" BETWEEN 1 AND 1048576 AND "cmsByteCount" BETWEEN 1 AND 65536)
);

CREATE TRIGGER "m365_mail_ev_immutable"
  BEFORE UPDATE OR DELETE ON "M365MailAuthorizationEvidence"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "M365SecondaryArchiveResource" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "draftId" UUID NOT NULL,
  "draftRevision" BIGINT NOT NULL,
  "connectionRevisionId" UUID NOT NULL,
  "capabilityVerificationId" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "siteId" VARCHAR(500) NOT NULL,
  "driveId" VARCHAR(500) NOT NULL,
  "rootFolderId" VARCHAR(500) NOT NULL,
  "displayUrl" VARCHAR(2048) NOT NULL,
  "accessProfile" VARCHAR(32) NOT NULL,
  "activatedByUserId" UUID NOT NULL,
  "activatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "M365SecondaryArchiveResource_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "m365_sec_arch_firm_fk" FOREIGN KEY ("firmId")
    REFERENCES "Firm"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX "m365_sec_arch_firm_idx"
  ON "M365SecondaryArchiveResource"("firmId", "activatedAt");

CREATE TRIGGER "m365_sec_arch_immutable"
  BEFORE UPDATE OR DELETE ON "M365SecondaryArchiveResource"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "PbcStorageCommandReceipt" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "actorSessionId" UUID NOT NULL,
  "actorEpoch" BIGINT NOT NULL,
  "requestId" UUID NOT NULL,
  "action" VARCHAR(24) NOT NULL,
  "reason" VARCHAR(1000) NOT NULL,
  "reviewBasis" CHAR(64) NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  "candidateCount" INTEGER NOT NULL,
  "status" VARCHAR(32) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PbcStorageCommandReceipt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pbc_stor_cmd_firm_fk" FOREIGN KEY ("firmId")
    REFERENCES "Firm"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "pbc_stor_cmd_req_key" UNIQUE ("firmId", "actorId", "requestId"),
  CONSTRAINT "pbc_stor_cmd_act_chk" CHECK ("action" IN ('BACKFILL', 'CLEANUP'))
);

CREATE TRIGGER "pbc_stor_cmd_immutable"
  BEFORE UPDATE OR DELETE ON "PbcStorageCommandReceipt"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "RecordsArchiveCopyTarget" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "targetRevision" INTEGER NOT NULL,
  "tenantId" VARCHAR(128) NOT NULL,
  "siteId" VARCHAR(500) NOT NULL,
  "driveId" VARCHAR(500) NOT NULL,
  "libraryRootItemId" VARCHAR(500) NOT NULL,
  "staffGroupId" VARCHAR(200) NOT NULL,
  "targetConfigurationSha256" CHAR(64) NOT NULL,
  "createdByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "RecordsArchiveCopyTarget_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rec_arch_copy_tgt_firm_fk" FOREIGN KEY ("firmId")
    REFERENCES "Firm"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "rec_arch_copy_tgt_scope_key" UNIQUE ("firmId", "id"),
  CONSTRAINT "rec_arch_copy_tgt_rev_key" UNIQUE ("firmId", "targetRevision")
);

CREATE TRIGGER "rec_arch_copy_tgt_immutable"
  BEFORE UPDATE OR DELETE ON "RecordsArchiveCopyTarget"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "RecordsArchiveCopyOperation" (
  "id" UUID NOT NULL,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "archiveId" UUID NOT NULL,
  "manifestId" UUID NOT NULL,
  "manifestVersion" INTEGER NOT NULL,
  "manifestSha256" CHAR(64) NOT NULL,
  "recordsProfileId" UUID NOT NULL,
  "recordsProfileVersion" INTEGER NOT NULL,
  "releaseId" UUID NOT NULL,
  "releasedArtifactId" UUID NOT NULL,
  "checkpointId" UUID NOT NULL,
  "clientSharePointSiteId" UUID,
  "targetRevisionId" UUID NOT NULL,
  "targetRevision" INTEGER NOT NULL,
  "targetConfigurationSha256" CHAR(64) NOT NULL,
  "authorizedStaffSha256" CHAR(64) NOT NULL,
  "destinationTenantId" VARCHAR(128) NOT NULL,
  "destinationSiteId" VARCHAR(500) NOT NULL,
  "destinationDriveId" VARCHAR(500) NOT NULL,
  "destinationLibraryRootItemId" VARCHAR(500) NOT NULL,
  "staffGroupId" VARCHAR(200) NOT NULL,
  "expectedPermissionsSha256" CHAR(64) NOT NULL,
  "operationStatus" VARCHAR(32) NOT NULL,
  "operationResultDigest" CHAR(64),
  "filesJson" JSONB NOT NULL,
  "requestedByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "RecordsArchiveCopyOperation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rec_arch_copy_op_arch_fk" FOREIGN KEY ("firmId", "clientId", "engagementId", "archiveId")
    REFERENCES "RecordsArchive"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "rec_arch_copy_op_tgt_fk" FOREIGN KEY ("firmId", "targetRevisionId")
    REFERENCES "RecordsArchiveCopyTarget"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX "rec_arch_copy_op_eng_idx"
  ON "RecordsArchiveCopyOperation"("firmId", "clientId", "engagementId", "createdAt");

CREATE TRIGGER "rec_arch_copy_op_immutable"
  BEFORE UPDATE OR DELETE ON "RecordsArchiveCopyOperation"
  FOR EACH ROW EXECUTE FUNCTION prevent_transition_mutation();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT ON
      "M365ManagedGroup",
      "M365ManagedGroupRetirement",
      "M365ExternalOperation",
      "M365MailAuthorizationEvidence",
      "M365SecondaryArchiveResource",
      "PbcStorageCommandReceipt",
      "RecordsArchiveCopyTarget",
      "RecordsArchiveCopyOperation"
      TO auditsphere_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_report') THEN
    GRANT SELECT ON
      "M365ManagedGroup",
      "M365ManagedGroupRetirement",
      "M365ExternalOperation",
      "M365MailAuthorizationEvidence",
      "M365SecondaryArchiveResource",
      "PbcStorageCommandReceipt",
      "RecordsArchiveCopyTarget",
      "RecordsArchiveCopyOperation"
      TO auditsphere_report;
  END IF;
END $$;
