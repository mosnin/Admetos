-- Recent suggestions use only active direct shares made by this person.
-- Contacts are not duplicated into a separate address book.
CREATE INDEX files_recent_people ON share(org_id, created_by, created_at DESC, id)
 WHERE grantee_kind='person' AND created_by_type='user';
