CREATE TABLE wallets(network TEXT PRIMARY KEY CHECK(network IN ('LTC','SOL','TRON')),address TEXT NOT NULL,updated INTEGER NOT NULL) STRICT;
INSERT INTO plans(id,title,cents,days,bytes,devices,active) VALUES('standard','Standard',500,30,429496729600,3,1);
INSERT INTO audit(actor,action,target,at) VALUES('deployment','plan.create','standard',unixepoch());
