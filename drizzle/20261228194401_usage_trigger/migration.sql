-- Keeps accounts.used_bytes and used_keys. As a trigger it also covers expiry
-- and stays right under concurrent writes; the checks on accounts then reject a
-- write that goes over a limit.
CREATE FUNCTION entries_track_usage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE accounts SET used_bytes = used_bytes + NEW.bytes, used_keys = used_keys + 1 WHERE id = NEW.account_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE accounts SET used_bytes = used_bytes - OLD.bytes, used_keys = used_keys - 1 WHERE id = OLD.account_id;
  ELSE
    UPDATE accounts SET used_bytes = used_bytes + NEW.bytes - OLD.bytes WHERE id = NEW.account_id;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER entries_track_insert_delete AFTER INSERT OR DELETE ON entries
  FOR EACH ROW EXECUTE FUNCTION entries_track_usage();
--> statement-breakpoint
CREATE TRIGGER entries_track_update AFTER UPDATE ON entries
  FOR EACH ROW WHEN (OLD.bytes IS DISTINCT FROM NEW.bytes) EXECUTE FUNCTION entries_track_usage();
