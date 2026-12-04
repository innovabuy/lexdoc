-- EXT-1 (2026-12-04) — migration additive : jetons hachés (activation, réinitialisation), version du mot de passe,
-- statut de l'e-mail d'invitation, dates de partage extranet, statut d'e-mail DISABLED. Aucune donnée modifiée.
-- AlterEnum
ALTER TYPE "EmailStatus" ADD VALUE 'DISABLED';

-- AlterTable
ALTER TABLE "client_accesses" ADD COLUMN     "activationTokenHash" TEXT,
ADD COLUMN     "invitationEmailAt" TIMESTAMP(3),
ADD COLUMN     "invitationEmailError" TEXT,
ADD COLUMN     "invitationEmailStatus" TEXT,
ADD COLUMN     "passwordVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "resetTokenExpiresAt" TIMESTAMP(3),
ADD COLUMN     "resetTokenHash" TEXT;

-- AlterTable
ALTER TABLE "documents" ADD COLUMN     "extranetNotifiedAt" TIMESTAMP(3),
ADD COLUMN     "extranetSharedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "client_accesses_activationTokenHash_key" ON "client_accesses"("activationTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "client_accesses_resetTokenHash_key" ON "client_accesses"("resetTokenHash");

