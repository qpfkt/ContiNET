"""Run inside the isolated fleet container. No public origin or VPN account is used."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
import vpn

HOST = "fixture.example.test"
LOCAL = "127.0.0.1"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"private integration fixture")


@contextmanager
def service(port, tls=False):
    with ThreadingHTTPServer((LOCAL, port), Handler) as server:
        if tls:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.minimum_version = ssl.TLSVersion.TLSv1_3
            context.set_alpn_protocols(["h2", "http/1.1"])
            context.load_cert_chain(vpn.CERT, vpn.KEY)
            server.socket = context.wrap_socket(server.socket, server_side=True)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield
        finally:
            server.shutdown()
            thread.join()


@contextmanager
def process(path, config):
    # Avoid ever dumping client credentials or engine configuration to CI output.
    path.write_text(json.dumps(config))
    subprocess.run([vpn.SB, "check", "-c", path], check=True, capture_output=True)
    child = subprocess.Popen([vpn.SB, "run", "-c", path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        time.sleep(1)
        if child.poll() is not None:
            raise RuntimeError(path.name + " failed to start")
        yield
    finally:
        child.terminate()
        child.wait(timeout=8)


def client(uri):
    item = urlsplit(uri)
    q = parse_qs(item.query)
    tls = {"enabled": True, "server_name": q["sni"][0]}
    out = {"type": item.scheme, "server": item.hostname, "server_port": item.port, "tls": tls}
    if item.scheme == "vless":
        out.update(uuid=item.username, flow=q["flow"][0])
        tls.update(utls=dict(enabled=True, fingerprint=q["fp"][0]),
                   reality=dict(enabled=True, public_key=q["pbk"][0], short_id=q["sid"][0]))
    else:
        assert item.scheme == "hysteria2"
        out.update(password=item.username)
        tls.update(insecure=q["insecure"][0] == "1", alpn=["h3"])
    return {"inbounds": [{"type": "socks", "listen": LOCAL, "listen_port": 11080}], "outbounds": [out]}


def main(root):
    vpn.USAGE_PATH = str(root / "usage.json")
    vpn.CERT, vpn.KEY = str(root / "cert.pem"), str(root / "key.pem")
    subprocess.run(["openssl", "req", "-x509", "-nodes", "-newkey", "ec", "-pkeyopt",
                    "ec_paramgen_curve:prime256v1", "-days", "1", "-keyout", vpn.KEY, "-out", vpn.CERT,
                    "-subj", "/CN=" + HOST, "-addext", "subjectAltName=DNS:" + HOST], capture_output=True, check=True)
    pair = subprocess.check_output([vpn.SB, "generate", "reality-keypair"], text=True)
    keys = dict(line.split(": ", 1) for line in pair.splitlines() if ": " in line)
    state = vpn.State.__new__(vpn.State)
    state.s = dict(ip=LOCAL, sni=HOST, hy2_sni=HOST, vless_port=14443, hy2_port=14443, sid=secrets.token_hex(8),
                   priv=keys["PrivateKey"], pub=keys["PublicKey"], agent_only=True)
    state.nodes = [dict(name="Fixture", direct=True)]
    state.subs = [vpn.default_sub(state.s, state.nodes)]
    legacy = state.links(state.subs[0])
    row = dict(id="all", name="Fixture", token=state.subs[0]["token"], day=1, limit=1, bytes=0, epoch=0,
               period=int(time.time()), peerBytes=0, selection="import", legacy=True, nodes=["Fixture"],
               auto=True, enabled=True)
    vpn.reconcile(state, [row])
    assert state.links(state.subs[0]) == legacy
    config = state.config()
    config["inbounds"][0]["tls"]["reality"]["handshake"]["server_port"] = 10443
    with service(10443, tls=True), service(18080), process(root / "server.json", config):
        for uri in legacy:
            with process(root / "client.json", client(uri)):
                response = subprocess.run(["curl", "-fsS", "--max-time", "15", "--noproxy", "",
                                           "--proxy", "socks5h://127.0.0.1:11080", "http://127.0.0.1:18080/"],
                                          capture_output=True)
                if response.returncode or response.stdout != b"private integration fixture":
                    raise RuntimeError(urlsplit(uri).scheme + " fixture request failed")
                print(urlsplit(uri).scheme + " transport passed")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        main(Path(folder))
