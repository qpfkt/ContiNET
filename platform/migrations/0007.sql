-- Previous reports must be refreshed before they can authorize a charge.
ALTER TABLE servers ADD COLUMN guard_ok INTEGER NOT NULL DEFAULT 0 CHECK(guard_ok IN (0,1));
CREATE VIEW ready_servers AS
 SELECT id FROM servers
 WHERE enabled=1 AND credential IS NOT NULL AND report IS NOT NULL
 AND guard_ok=1 AND seen>unixepoch()-150;

-- A purchase intent never reserves funds or starts the subscription clock.
-- Only one can be active per customer, even with concurrent checkout requests.
CREATE TABLE pending_purchases(
 uid TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE,
 id TEXT NOT NULL UNIQUE, plan TEXT NOT NULL REFERENCES plans,
 previous INTEGER NOT NULL, created INTEGER NOT NULL, renew INTEGER NOT NULL,
 automatic INTEGER NOT NULL, cents INTEGER NOT NULL
) STRICT;
CREATE TRIGGER invalidate_pending_plan AFTER UPDATE ON plans BEGIN
 DELETE FROM pending_purchases WHERE plan=NEW.id;
END;
CREATE TRIGGER invalidate_pending_customer AFTER UPDATE OF expires,plan,renew,suspended,role ON users BEGIN
 DELETE FROM pending_purchases WHERE uid=NEW.id;
END;
