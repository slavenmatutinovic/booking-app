ALTER TABLE "Apartment"
  ADD CONSTRAINT "Apartment_name_non_empty_check"
  CHECK (char_length(btrim("name")) >= 2);-- This is an empty migration.