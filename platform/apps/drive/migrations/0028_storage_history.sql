-- Retain the actual price attempted. Refused attempts never count as charges.
ALTER TABLE storage_day ADD COLUMN micros INTEGER CHECK(micros>=0);
UPDATE storage_day SET micros=0 WHERE billed='free';
CREATE INDEX files_cost_charged ON storage_day(org_id,billed,day);
