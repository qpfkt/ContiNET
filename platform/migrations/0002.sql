CREATE TABLE tickets(
 id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, subject TEXT NOT NULL,
 category TEXT NOT NULL CHECK(category IN ('payment','technical','account','other')),
 cents INTEGER, status TEXT NOT NULL CHECK(status IN ('open','answered','closed')),
 created INTEGER NOT NULL, updated INTEGER NOT NULL
) STRICT;
CREATE INDEX ticket_owner ON tickets(uid,updated);
CREATE INDEX ticket_inbox ON tickets(status,updated);
CREATE TABLE messages(
 id INTEGER PRIMARY KEY, ticket TEXT NOT NULL REFERENCES tickets ON DELETE CASCADE,
 author TEXT NOT NULL REFERENCES users, body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000), at INTEGER NOT NULL
) STRICT;
CREATE INDEX thread ON messages(ticket,id);
