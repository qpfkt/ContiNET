-- Customer feed preferences never modify the fleet's assigned locations.
ALTER TABLE links ADD COLUMN hidden_nodes TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(hidden_nodes));
