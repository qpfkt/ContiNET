PRAGMA foreign_keys = ON;
CREATE TABLE plans(
 id TEXT PRIMARY KEY, title TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents>0),
 days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 3660), bytes INTEGER NOT NULL CHECK(bytes>=0),
 devices INTEGER NOT NULL CHECK(devices>=0), active INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE TABLE users(
 id TEXT PRIMARY KEY, username TEXT UNIQUE COLLATE NOCASE NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('customer','owner','admin','support')),
 password TEXT NOT NULL, recovery TEXT UNIQUE, totp TEXT, last_step INTEGER NOT NULL DEFAULT -1,
 suspended INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1,
 plan TEXT REFERENCES plans, expires INTEGER NOT NULL DEFAULT 0,
 renew INTEGER NOT NULL DEFAULT 0, balance INTEGER NOT NULL DEFAULT 0 CHECK(balance>=0),
 created INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX one_owner ON users(role) WHERE role='owner';
CREATE TABLE sessions(
 digest TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
 version INTEGER NOT NULL, expires INTEGER NOT NULL
) STRICT;
CREATE INDEX session_expiry ON sessions(expires);
CREATE TABLE attempts(bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL, until_at INTEGER NOT NULL) STRICT;
CREATE TABLE audit(id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
CREATE TABLE servers(
 id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, enrollment TEXT UNIQUE, deadline INTEGER NOT NULL,
 credential TEXT UNIQUE, seen INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
 report TEXT, revision INTEGER NOT NULL DEFAULT 0, applied INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE links(
 id TEXT PRIMARY KEY, uid TEXT REFERENCES users ON DELETE CASCADE, token TEXT UNIQUE NOT NULL,
 secret TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
 bytes INTEGER NOT NULL DEFAULT 0, devices INTEGER NOT NULL DEFAULT 0, reset_day INTEGER NOT NULL DEFAULT 1 CHECK(reset_day BETWEEN 1 AND 28),
 epoch INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX link_owner ON links(uid);
CREATE TABLE assignments(
 server TEXT NOT NULL REFERENCES servers ON DELETE CASCADE,
 link TEXT NOT NULL REFERENCES links ON DELETE CASCADE, local_id TEXT NOT NULL,
 selection TEXT NOT NULL DEFAULT '[]', auto INTEGER NOT NULL DEFAULT 1,
 payload TEXT, used INTEGER NOT NULL DEFAULT 0 CHECK(used>=0), period INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(server,link), UNIQUE(server,local_id)
) STRICT;
CREATE TABLE commands(
 id TEXT PRIMARY KEY, server TEXT NOT NULL REFERENCES servers ON DELETE CASCADE,
 body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', created INTEGER NOT NULL
) STRICT;
CREATE INDEX queue ON commands(server,status);
CREATE TABLE requests(
 id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, coin TEXT NOT NULL, address TEXT NOT NULL,
 units INTEGER NOT NULL CHECK(units>0), cents INTEGER NOT NULL CHECK(cents>0),
 created INTEGER NOT NULL, expires INTEGER NOT NULL, reference TEXT UNIQUE,
 paid TEXT UNIQUE, UNIQUE(coin,address,units)
) STRICT;
CREATE TABLE transfers(
 id TEXT PRIMARY KEY, tx TEXT NOT NULL, coin TEXT NOT NULL, address TEXT NOT NULL,
 units INTEGER NOT NULL CHECK(units>0), observed INTEGER NOT NULL, reference TEXT,
 request TEXT UNIQUE REFERENCES requests, claimed_by TEXT REFERENCES users
) STRICT;
CREATE TABLE ledger(
 id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, cents INTEGER NOT NULL CHECK(cents<>0),
 description TEXT NOT NULL, at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER apply_balance AFTER INSERT ON ledger BEGIN
 UPDATE users SET balance=balance+NEW.cents WHERE id=NEW.uid;
END;
CREATE TRIGGER settle AFTER UPDATE OF request ON transfers WHEN OLD.request IS NULL AND NEW.request IS NOT NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM requests r WHERE r.id=NEW.request AND r.paid IS NULL
 AND r.coin=NEW.coin AND r.address=NEW.address AND r.units=NEW.units AND r.created<=NEW.observed
 AND (NEW.reference IS NULL OR r.reference=NEW.reference)) THEN RAISE(ABORT,'invalid transfer') END;
 UPDATE requests SET paid=NEW.id WHERE id=NEW.request;
 INSERT INTO ledger SELECT 'deposit:'||NEW.id,uid,cents,'Balance top-up',NEW.observed FROM requests WHERE id=NEW.request;
END;
CREATE TRIGGER no_reassign BEFORE UPDATE OF request ON transfers WHEN OLD.request IS NOT NULL BEGIN
 SELECT RAISE(ABORT,'already credited');
END;
CREATE TABLE purchases(
 id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, plan TEXT NOT NULL REFERENCES plans,
 previous INTEGER NOT NULL, at INTEGER NOT NULL, renew INTEGER NOT NULL
) STRICT;
CREATE TRIGGER purchase AFTER INSERT ON purchases BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM users u JOIN plans p ON p.id=NEW.plan
 WHERE u.id=NEW.uid AND u.role='customer' AND u.suspended=0 AND p.active=1
 AND u.balance>=p.cents AND u.expires=NEW.previous)
 THEN RAISE(ABORT,'purchase refused') END;
 INSERT INTO ledger SELECT 'plan:'||NEW.id,NEW.uid,-cents,title,NEW.at FROM plans WHERE id=NEW.plan;
 UPDATE users SET plan=NEW.plan,renew=NEW.renew,
 expires=max(expires,NEW.at)+(SELECT days*86400 FROM plans WHERE id=NEW.plan) WHERE id=NEW.uid;
 UPDATE links SET bytes=(SELECT bytes FROM plans WHERE id=NEW.plan),
 devices=(SELECT devices FROM plans WHERE id=NEW.plan) WHERE uid=NEW.uid;
END;
CREATE TABLE cursors(network TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
