-- A reverse identity lookup must not scan every ordinary relationship
-- to a busy record. Keep this sparse. Forward alias lookups already have
-- the (orgid, from_urn, rel, to_urn) primary key.
CREATE INDEX links_same_as_reverse ON links (orgid, to_urn, from_urn) WHERE rel = 'same_as';
