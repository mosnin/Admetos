-- Review old versions in stable size order without indexing private names.
CREATE INDEX files_version_review ON file_version(org_id, bytes DESC, id DESC, file_id)
  WHERE scan = 'clean';
