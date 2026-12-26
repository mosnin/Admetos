-- Personal decoration follows a folder through renames and moves. Other
-- members' views and shared folder metadata are unaffected.
ALTER TABLE file_preference ADD COLUMN color TEXT CHECK(
  color IN ('blue','teal','green','amber','coral','pink','violet','slate')
);
CREATE TABLE files_display (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  layout TEXT NOT NULL CHECK(layout IN ('list','grid')),
  sort_by TEXT NOT NULL CHECK(sort_by IN ('name','type','size','updated','default')),
  ascending INTEGER NOT NULL CHECK(ascending IN (0,1)),
  PRIMARY KEY (org_id,user_id)
);
