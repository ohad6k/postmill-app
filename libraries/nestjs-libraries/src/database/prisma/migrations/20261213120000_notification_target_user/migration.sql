-- AlterTable
ALTER TABLE "Notifications" ADD COLUMN     "targetUserId" TEXT;

-- CreateIndex
CREATE INDEX "Notifications_organizationId_targetUserId_createdAt_idx" ON "Notifications"("organizationId", "targetUserId", "createdAt");

-- AddForeignKey
ALTER TABLE "Notifications" ADD CONSTRAINT "Notifications_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
