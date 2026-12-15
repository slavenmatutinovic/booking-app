-- CreateIndex
CREATE INDEX "Booking_email_idx" ON "Booking"("email");

-- CreateIndex
CREATE INDEX "ReservationRequest_status_expiresAt_idx" ON "ReservationRequest"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "ReservationRequest_email_idx" ON "ReservationRequest"("email");
