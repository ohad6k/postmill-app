-- Per-user visibility for in-app notifications. An empty array keeps the
-- historical org-wide behaviour; a non-empty array limits the row to those users.
ALTER TABLE "Notifications" ADD COLUMN "audienceUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
