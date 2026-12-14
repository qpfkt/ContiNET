-- A prepaid extension starts at the previous expiry, even if bought early.
-- Keep boundaries independent of future edits to the plan duration.
CREATE TABLE quota_terms(
 uid TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
 starts INTEGER NOT NULL,
 migrated INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(uid,starts)
) STRICT;
INSERT OR IGNORE INTO quota_terms(uid,starts,migrated)
 SELECT p.uid,max(p.previous,p.at),unixepoch()
 FROM purchases p JOIN users u ON u.id=p.uid
 WHERE max(p.previous,p.at)<u.expires;
-- Accounts granted directly may not have a purchase history.
INSERT INTO quota_terms(uid,starts,migrated)
 SELECT u.id,unixepoch(),unixepoch() FROM users u
 WHERE u.role='customer' AND u.expires>unixepoch()
 AND NOT EXISTS(SELECT 1 FROM quota_terms t WHERE t.uid=u.id AND t.starts<=unixepoch());

CREATE TRIGGER purchase_term AFTER INSERT ON purchases BEGIN
 INSERT INTO quota_terms(uid,starts) VALUES(NEW.uid,max(NEW.previous,NEW.at))
 ON CONFLICT(uid,starts) DO UPDATE SET migrated=0;
END;

-- The migration's calendar counter is valid only in the term already underway.
CREATE VIEW quota_links AS
 SELECT l.*,t.starts AS term_start,
 min(u.expires,coalesce((SELECT min(n.starts) FROM quota_terms n
   WHERE n.uid=l.uid AND n.starts>t.starts),u.expires)) AS term_end,
 CASE WHEN t.migrated>0 AND t.starts<=t.migrated THEN
 unixepoch(t.migrated,'unixepoch','start of month',
   CASE WHEN cast(strftime('%d',t.migrated,'unixepoch') AS INTEGER)<l.reset_day
   THEN '-1 month' ELSE '+0 months' END, printf('+%d days',l.reset_day-1))
 END AS carry_from
 FROM links l LEFT JOIN users u ON l.uid=u.id
 LEFT JOIN quota_terms t ON t.uid=l.uid AND t.starts=(
   SELECT max(q.starts) FROM quota_terms q WHERE q.uid=l.uid AND q.starts<=unixepoch());
