-- Immutable storage only. A future authenticated writer must independently verify the
-- current exact membership and provider identity/sign-in evidence before insertion.
CREATE TYPE "PortalFirstSignInIdentityPath" AS ENUM ('PROVISIONED_MEMBER', 'EXTERNAL_IDENTITY', 'UNOBSERVED');

CREATE TABLE "PortalFirstSignInReceipt" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "portalUserId" UUID NOT NULL,
    "membershipId" UUID NOT NULL,
    "identityPath" "PortalFirstSignInIdentityPath" NOT NULL,
    "termsVersion" TEXT NOT NULL,
    "observedSignInAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PortalFirstSignInReceipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PortalFirstSignInReceipt_scope_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId", "membershipId")
        REFERENCES "PortalMembership" ("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "PortalFirstSignInReceipt_user_fkey" FOREIGN KEY ("portalUserId", "membershipId")
        REFERENCES "PortalMembership" ("portalUserId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "PortalFirstSignInReceipt_terms_check" CHECK ("termsVersion" ~ '[^[:space:]]'),
    CONSTRAINT "PortalFirstSignInReceipt_observation_check" CHECK (
        ("identityPath" = 'PROVISIONED_MEMBER' AND "observedSignInAt" IS NOT NULL AND "observedSignInAt" <= "completedAt")
        OR ("identityPath" <> 'PROVISIONED_MEMBER' AND "observedSignInAt" IS NULL)
    )
);

CREATE UNIQUE INDEX "PortalFirstSignInReceipt_firmId_portalUserId_key" ON "PortalFirstSignInReceipt" ("firmId", "portalUserId");

CREATE FUNCTION portal_first_sign_in_receipt_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Portal first-sign-in receipts are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER portal_first_sign_in_receipt_immutable
    BEFORE UPDATE OR DELETE OR TRUNCATE ON "PortalFirstSignInReceipt"
    FOR EACH STATEMENT EXECUTE FUNCTION portal_first_sign_in_receipt_immutable();
