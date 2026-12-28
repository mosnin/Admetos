-- An action grant is tied to the reviewed manifest as well as the install.
ALTER TABLE files_app_grant ADD COLUMN viewer_action TEXT;
ALTER TABLE files_app_grant ADD COLUMN action_stamp TEXT;
