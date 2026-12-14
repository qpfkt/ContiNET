"""Offline tests for server-local backup and restore."""
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
import vpn


class BackupTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        (self.base / "www").mkdir()
        paths = ("S_PATH", "N_PATH", "SUBS_PATH", "USAGE_PATH", "AGENT_PATH", "SB_CONF",
                 "CERT", "KEY", "FIRST_PW", "LOCK", "SB")
        self.override = patch.multiple(vpn, **{key: str(self.base / key) for key in paths},
                                       D=str(self.base), WEB=str(self.base / "www"),
                                       CADDYFILE=str(self.base / "Caddyfile"),
                                       ids=lambda *args: (vpn.os.getuid(), vpn.os.getgid()))
        self.override.start()
        self.addCleanup(self.override.stop)
        self.server = dict(name="Local", ip="192.0.2.1", subdomain="vpn.example", priv="private",
                           pub="public", sid="test", sni="example.test", hy2_sni="example.test",
                           vless_port=443, hy2_port=443, panel_port=8099, api_port=8098,
                           panel_token="panel-token", sub_port=8443, sub_http_port=80,
                           panel_secret="panel", api_secret="api")
        self.nodes = [dict(name="Local", direct=True)]
        self.subs = [vpn.default_sub(self.server, self.nodes)]
        vpn.save_json(vpn.S_PATH, self.server)
        vpn.save_json(vpn.N_PATH, self.nodes)
        vpn.save_json(vpn.SUBS_PATH, self.subs)
        vpn.save_json(vpn.AGENT_PATH, {"id": "agent-original", "key": "agent-secret",
                                       "origin": "https://control.example"})
        Path(vpn.CERT).write_text("certificate", encoding="utf-8")
        Path(vpn.KEY).write_text("private-certificate-key", encoding="utf-8")
        Path(vpn.SB).touch()

    def archive(self, members):
        path = self.base / "input.tgz"
        with tarfile.open(path, "w:gz") as archive:
            for name, data, kind in members:
                info = tarfile.TarInfo(name)
                if kind == "file":
                    info.size = len(data)
                    archive.addfile(info, io.BytesIO(data))
                else:
                    info.type = tarfile.SYMTYPE
                    info.linkname = "../../etc/passwd"
                    archive.addfile(info)
        return path

    def valid_members(self):
        manifest = json.dumps({"made_by": "ContiNET test", "managed_server_id": "agent-original"}).encode()
        return [("backup.json", manifest, "file")] + [
            (name, Path(vpn.backup_paths()[name]).read_bytes(), "file")
            for name in ("server.json", "nodes.json", "subs.json")]

    def test_backup_round_trips_only_allowlisted_local_files(self):
        archive_path = self.base / "backup.tgz"
        archive_path.write_bytes(vpn.make_backup())
        files, settings = vpn.read_backup(str(archive_path))
        self.assertEqual(settings["priv"], "private")
        self.assertEqual(set(files), {"backup.json", "server.json", "nodes.json", "subs.json", "cert.pem", "key.pem"})
        self.assertNotIn("agent.json", files)
        self.assertEqual(json.loads(files["backup.json"].decode("utf-8"))["managed_server_id"], "agent-original")
        self.assertNotIn("agent-secret", b"".join(files.values()).decode("utf-8"))

    def test_unmanaged_backup_marks_no_managed_identity(self):
        Path(vpn.AGENT_PATH).unlink()
        backup_path = self.base / "standalone.tgz"
        backup_path.write_bytes(vpn.make_backup())
        files, _ = vpn.read_backup(str(backup_path))
        self.assertIsNone(json.loads(files["backup.json"].decode("utf-8"))["managed_server_id"])

    def test_rejects_unlisted_duplicate_oversized_and_incomplete_members(self):
        bad_cases = [
            self.valid_members() + [("agent.json", b"{}", "file")],
            self.valid_members() + [("../outside", b"x", "file")],
            self.valid_members() + [("server.json", b"{}", "file")],
            self.valid_members() + [("key.pem", b"x" * (vpn.BACKUP_MAX_FILE + 1), "file")],
            self.valid_members() + [("nodes.json", b"link", "symlink")],
            [("server.json", b"{}", "file")],
        ]
        for members in bad_cases:
            with self.subTest(members=[entry[0] for entry in members]):
                with self.assertRaises(vpn.Fail):
                    vpn.read_backup(str(self.archive(members)))

    def test_restore_preserves_agent_identity_and_rebuilds_services(self):
        backup_path = self.base / "restore.tgz"
        original_agent = Path(vpn.AGENT_PATH).read_bytes()
        backup_path.write_bytes(vpn.make_backup())
        Path(vpn.S_PATH).unlink()  # no pre-restore archive for this isolated first-run fixture
        with patch.object(vpn, "run", return_value=(0, '{"ip":"192.0.2.1"}', "")), patch.object(vpn, "reload_singbox", return_value="ok"), patch.object(vpn, "cmd_restart") as restart:
            vpn.cmd_restore(str(backup_path), yes=True)
        self.assertEqual(Path(vpn.AGENT_PATH).read_bytes(), original_agent)
        self.assertTrue(Path(vpn.SB_CONF).exists())
        self.assertFalse((self.base / "Caddyfile").exists())
        restart.assert_called_once_with()
        self.assertEqual(json.loads(Path(vpn.S_PATH).read_text(encoding="utf-8"))["priv"], "private")

    def test_restore_rejects_archive_from_different_managed_identity(self):
        backup_path = self.base / "restore-other.tgz"
        backup_path.write_bytes(vpn.make_backup())
        vpn.save_json(vpn.AGENT_PATH, {"id": "different-agent", "key": "different-secret",
                                       "origin": "https://control.example"})
        before = Path(vpn.S_PATH).read_bytes()
        with patch.object(vpn, "cmd_restart") as restart:
            with self.assertRaises(vpn.Fail):
                vpn.cmd_restore(str(backup_path), yes=True)
        self.assertEqual(Path(vpn.S_PATH).read_bytes(), before)
        restart.assert_not_called()


if __name__ == "__main__":
    unittest.main()
