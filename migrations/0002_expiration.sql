CREATE INDEX sessions_expiry ON sessions(expires);
CREATE INDEX oauth_expiry ON oauth(expires);
CREATE INDEX devices_expiry ON devices(expires);
CREATE INDEX quotas_expiry ON quotas(expires);

-- Expiration is enforced by every lookup. Reclaim rows on the first new
-- rate-limit bucket after the hour, even on accounts without Cron Triggers.
CREATE TRIGGER expire_workshop_records AFTER INSERT ON quotas
WHEN NEW.bucket <> 'maintenance' AND NOT EXISTS (
  SELECT 1 FROM quotas WHERE bucket='maintenance' AND expires>unixepoch()
)
BEGIN
  DELETE FROM sessions WHERE expires<=unixepoch();
  DELETE FROM oauth WHERE expires<=unixepoch();
  DELETE FROM devices WHERE expires<=unixepoch();
  DELETE FROM quotas WHERE expires<=unixepoch();
  INSERT INTO quotas(bucket,count,expires) VALUES('maintenance',0,unixepoch()+3600);
END;
