-- Replace these dedicated role names if necessary. Run under a trusted
-- administrator after verifying ownership and all three function bodies.
GRANT USAGE ON SCHEMA admetos_read TO product_reader;
GRANT EXECUTE ON FUNCTION admetos_read.identify(text,text,text,text,text,text),
  admetos_read.admit(text,text,text,text,text,text,text,text),
  admetos_read.project(uuid,text,text,text,bigint,text) TO product_reader;
GRANT USAGE ON SCHEMA admetos_mcp TO product_tickets;
GRANT SELECT, INSERT, DELETE ON admetos_mcp.read_redemptions TO product_tickets;
