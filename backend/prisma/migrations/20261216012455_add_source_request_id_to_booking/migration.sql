/*
  Warnings:

  - A unique constraint covering the columns `[sourceRequestId]` on the table `Booking` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "sourceRequestId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Booking_sourceRequestId_key" ON "Booking"("sourceRequestId");

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_sourceRequestId_fkey" FOREIGN KEY ("sourceRequestId") REFERENCES "ReservationRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
