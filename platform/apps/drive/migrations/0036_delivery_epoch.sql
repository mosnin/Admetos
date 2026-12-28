-- New handoffs and delivery restrictions invalidate outstanding short-lived
-- byte and ZIP tickets without changing any version bytes.
ALTER TABLE file ADD COLUMN delivery_epoch TEXT;
