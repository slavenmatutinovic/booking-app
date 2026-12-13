-- This is an empty migration.CREATE EXTENSION IF NOT EXISTS btree_gist;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ApartmentRate_no_overlapping_dates_per_capacity'
  ) THEN
    ALTER TABLE "ApartmentRate"
    ADD CONSTRAINT "ApartmentRate_no_overlapping_dates_per_capacity"
    EXCLUDE USING gist (
      "apartmentId" WITH =,
      "capacity" WITH =,
      daterange("startDate", "endDate", '[)') WITH &&
    );
  END IF;
END $$;
