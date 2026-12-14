-- Retry a failed debit only while the same renewal is still due.
CREATE TABLE renewal_retries(
 uid TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE,
 failures INTEGER NOT NULL CHECK(failures>0),
 retry_at INTEGER NOT NULL
) STRICT;
CREATE INDEX renew_due ON users(expires,id) WHERE renew=1 AND suspended=0;
CREATE TRIGGER clear_renewal_retry AFTER UPDATE OF expires,renew,plan ON users
WHEN NEW.expires<>OLD.expires OR NEW.renew=0 OR NEW.plan IS NOT OLD.plan BEGIN
 DELETE FROM renewal_retries WHERE uid=NEW.id;
END;
