CREATE TABLE registration(
 id INTEGER PRIMARY KEY CHECK(id=1), public INTEGER NOT NULL DEFAULT 0 CHECK(public IN (0,1))
) STRICT;
INSERT INTO registration VALUES(1,0);
CREATE TABLE invites(
 id TEXT PRIMARY KEY,digest TEXT NOT NULL UNIQUE,issuer TEXT NOT NULL REFERENCES users,
 created INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
 used_by TEXT UNIQUE REFERENCES users,used_at INTEGER
) STRICT;
ALTER TABLE users ADD COLUMN invitation TEXT;
CREATE TRIGGER require_invite BEFORE INSERT ON users
WHEN NEW.role='customer' AND (COALESCE((SELECT public FROM registration WHERE id=1),0)=0 OR NEW.invitation IS NOT NULL)
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM invites WHERE digest=NEW.invitation AND used_by IS NULL
 AND revoked=0 AND expires>unixepoch()) THEN RAISE(ABORT,'invitation required') END;
END;
CREATE TRIGGER redeem_invite AFTER INSERT ON users
WHEN NEW.role='customer' AND NEW.invitation IS NOT NULL
BEGIN
 UPDATE invites SET used_by=NEW.id,used_at=unixepoch() WHERE digest=NEW.invitation;
 UPDATE users SET invitation=NULL WHERE id=NEW.id;
END;
