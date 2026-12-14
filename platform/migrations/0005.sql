-- Both Telegram credentials live in Worker secrets. Only the owner can opt in.
CREATE TABLE telegram_settings(
 id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 retry_at INTEGER NOT NULL DEFAULT 0, last_sent INTEGER, last_failure INTEGER
) STRICT;
INSERT INTO telegram_settings(id) VALUES(1);

-- A delivered incident stays active until recovery, even across Worker restarts.
CREATE TABLE telegram_alerts(
 subject TEXT PRIMARY KEY, state TEXT NOT NULL, last_problem INTEGER NOT NULL
) STRICT;
