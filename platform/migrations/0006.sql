-- Rebuild both ends of the FK without disabling enforcement or replaying deposits.
DROP TRIGGER settle;
DROP TRIGGER no_reassign;
ALTER TABLE requests RENAME TO previous_requests;
ALTER TABLE transfers RENAME TO previous_transfers;
CREATE TABLE requests(
 id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, coin TEXT NOT NULL, address TEXT NOT NULL,
 units INTEGER NOT NULL CHECK(units>0), cents INTEGER NOT NULL CHECK(cents>0),
 created INTEGER NOT NULL, expires INTEGER NOT NULL, reference TEXT, paid TEXT UNIQUE,
 reviewed_transfer TEXT UNIQUE, review_only INTEGER NOT NULL DEFAULT 0 CHECK(review_only IN (0,1))
) STRICT;
CREATE TABLE transfers(
 id TEXT PRIMARY KEY, tx TEXT NOT NULL, coin TEXT NOT NULL, address TEXT NOT NULL,
 units INTEGER NOT NULL CHECK(units>0), observed INTEGER NOT NULL, reference TEXT,
 request TEXT UNIQUE REFERENCES requests, claimed_by TEXT REFERENCES users
) STRICT;
INSERT INTO requests(id,uid,coin,address,units,cents,created,expires,reference,paid)
 SELECT id,uid,coin,address,units,cents,created,expires,reference,paid FROM previous_requests;
INSERT INTO transfers SELECT * FROM previous_transfers;
DROP TABLE previous_transfers;
DROP TABLE previous_requests;
CREATE UNIQUE INDEX quote_reference ON requests(reference) WHERE reviewed_transfer IS NULL;
CREATE INDEX quote_amount ON requests(coin,address,units,expires);
CREATE INDEX unpaid_expiry ON requests(coin,expires) WHERE paid IS NULL;
CREATE INDEX customer_requests ON requests(uid,created);

-- Never issue overlapping unpaid quotes. Reference-free amounts that have
-- already been issued cannot safely distinguish a new sender from a late one.
CREATE TRIGGER reserve_quote BEFORE INSERT ON requests WHEN NEW.reviewed_transfer IS NULL BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM requests r
  WHERE r.coin=NEW.coin AND r.address=NEW.address AND r.units=NEW.units
    AND r.paid IS NULL AND r.expires>NEW.created AND r.created<NEW.expires)
 THEN RAISE(ABORT,'quote already reserved') END;
 SELECT CASE WHEN NEW.reference IS NULL AND NEW.review_only=0 AND EXISTS(
  SELECT 1 FROM requests r WHERE r.coin=NEW.coin AND r.address=NEW.address AND r.units=NEW.units)
 THEN RAISE(ABORT,'reused amount needs review') END;
END;

-- A transfer observed in the quote window may finalize later. Staff can
-- instead explicitly price a single unmatched output under a new receipt.
CREATE VIEW eligible_settlements AS
 SELECT r.id AS invoice,t.id AS transfer FROM transfers t JOIN requests r
 ON r.address=t.address AND r.coin=t.coin AND r.units=t.units
 WHERE r.paid IS NULL AND r.reference IS t.reference AND (
   r.reviewed_transfer=t.id OR
   (r.reviewed_transfer IS NULL AND r.review_only=0 AND r.created<=t.observed AND t.observed<r.expires)
 );
CREATE TRIGGER settle AFTER UPDATE OF request ON transfers WHEN OLD.request IS NULL AND NEW.request IS NOT NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM eligible_settlements WHERE invoice=NEW.request AND transfer=NEW.id)
 THEN RAISE(ABORT,'invalid transfer') END;
 UPDATE requests SET paid=NEW.id WHERE id=NEW.request;
 INSERT INTO ledger SELECT 'deposit:'||NEW.id,uid,cents,'Balance top-up',NEW.observed FROM requests WHERE id=NEW.request;
END;
CREATE TRIGGER no_reassign BEFORE UPDATE OF request ON transfers WHEN OLD.request IS NOT NULL BEGIN
 SELECT RAISE(ABORT,'already credited');
END;

-- Maintain a bounded confirmation grace period for retired receiving wallets.
CREATE TABLE retired_wallets(
 network TEXT NOT NULL, address TEXT NOT NULL, until_at INTEGER NOT NULL,
 PRIMARY KEY(network,address)
) STRICT;
