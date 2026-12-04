-- AlterTable
ALTER TABLE "documents" ADD COLUMN     "uploadedByClientAccessId" TEXT;

-- CreateIndex
CREATE INDEX "documents_uploadedByClientAccessId_createdAt_idx" ON "documents"("uploadedByClientAccessId", "createdAt");

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploadedByClientAccessId_fkey" FOREIGN KEY ("uploadedByClientAccessId") REFERENCES "client_accesses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

