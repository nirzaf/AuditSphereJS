-- Self-maintained profile details for the ported AuditSphere UI (source UserProfile).
CREATE TABLE "UserProfile" (
    "userId" UUID NOT NULL,
    "position" VARCHAR(120),
    "gender" VARCHAR(20),
    "dateOfBirth" DATE,
    "mobileNumber" VARCHAR(24),
    "joinedDate" DATE,
    "revision" BIGINT NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "UserProfile_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "UserProfile_gender_check" CHECK ("gender" IS NULL OR "gender" IN ('FEMALE', 'MALE', 'OTHER', 'PREFER_NOT_TO_SAY')),
    CONSTRAINT "UserProfile_revision_check" CHECK ("revision" >= 1),
    CONSTRAINT "UserProfile_dates_check" CHECK ("dateOfBirth" IS NULL OR "joinedDate" IS NULL OR "joinedDate" > "dateOfBirth")
);

ALTER TABLE "UserProfile" ADD CONSTRAINT "UserProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
