"""Run only the existing Python authentication handlers, with ephemeral state."""
import http.server
from pathlib import Path
import secrets
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
import vpn

settings = {
    "panel_secret": secrets.token_hex(32),
    "panel_hash": vpn.hash_pw("fixture"),
}
vpn.load = lambda path: settings
with http.server.HTTPServer(("127.0.0.1", 0), vpn.Panel) as server:
    print(server.server_port, flush=True)
    server.serve_forever()
