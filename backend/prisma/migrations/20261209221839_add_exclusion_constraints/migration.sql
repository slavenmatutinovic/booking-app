CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "Booking"
ADD CONSTRAINT "Booking_no_overlapping_confirmed_dates"
EXCLUDE USING gist (
  "apartmentId" WITH =,
  daterange("startDate", "endDate", '[)') WITH &&
)
WHERE ("status" = 'CONFIRMED');

ALTER TABLE "ApartmentRate"
ADD CONSTRAINT "ApartmentRate_no_overlapping_dates_per_capacity"
EXCLUDE USING gist (
  "apartmentId" WITH =,
  "capacity" WITH =,
  daterange("startDate", "endDate", '[)') WITH &&
);
