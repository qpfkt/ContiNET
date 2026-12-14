"""Offline tests for managed nodes. Never open real network sockets or touch /etc."""
import base64
import io
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
import vpn


WG_PRIVATE, WG_PUBLIC, WG_PSK = [base64.b64encode(bytes([x]) * 32).decode() for x in (1, 2, 3)]
WG_TEXT = f"""[Interface]
PrivateKey = {WG_PRIVATE}
Address = 10.0.0.2/32
DNS = 10.0.0.1
MTU = 1380
[Peer]
# private comment {WG_PRIVATE}
PublicKey = {WG_PUBLIC}
PresharedKey = {WG_PSK}
Endpoint = wg.example.test:51820
AllowedIPs = 0.0.0.0/0, ::/0
PersistentKeepalive = 20
"""
WG_INFO = {"ip": "192.0.2.80", "country": "NL"}


class FleetTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        paths = ("S_PATH", "N_PATH", "SUBS_PATH", "USAGE_PATH", "AGENT_PATH", "SB_CONF",
                 "GUARD_STATUS", "FLEET_SEATS", "LOCK")
        self.override = patch.multiple(vpn, **{k: str(self.base / k) for k in paths},
                                       D=str(self.base), WEB=str(self.base / "www"),
                                       ids=lambda *args: (vpn.os.getuid(), vpn.os.getgid()))
        self.override.start()
        self.addCleanup(self.override.stop)
        self.mock(vpn, "run", return_value=(0, "", ""))
        self.mock(vpn, "singbox_pids", return_value=[1234])
        self.reload = self.mock(vpn, "reload_singbox", return_value="ok")
        self.origin = self.mock(vpn, "agent_request")
        Path(vpn.WEB).mkdir()
        self.server = dict(name="Local", ip="127.0.0.1", subdomain="legacy.example", sub_port=18443,
                           vless_port=14443, hy2_port=14443, priv="private", pub="public", sid="test",
                           sni="example.test", hy2_sni="example.test", api_secret="internal")
        self.nodes = [dict(name="Local", direct=True, cc="JP"),
                      {"name": "Remote", "host": "localhost", "port": 11080, "user": "socks-user",
                       "pass": "socks-password"}]
        self.sub = vpn.default_sub(self.server, self.nodes)
        self.sub["nodes"] = ["Local"]
        del self.sub["creds"]["Remote"]
        vpn.save_json(vpn.S_PATH, self.server)
        vpn.save_json(vpn.N_PATH, self.nodes)
        vpn.save_json(vpn.SUBS_PATH, [self.sub])
        vpn.save_json(vpn.AGENT_PATH, dict(key="test", origin="https://control.example"))
        st = vpn.State()
        st.commit()
        self.reload.reset_mock()
        start = vpn.datetime.datetime.now(vpn.datetime.timezone.utc).replace(day=1, hour=0, minute=0, second=0)
        self.row = dict(id="all", token=self.sub["token"], name=self.sub["name"], epoch=0, enabled=True,
                        auto=True, nodes=self.sub["nodes"], selection="import", legacy=True,
                        limit=2, day=1, bytes=0, peerBytes=0, remote=[], period=int(start.timestamp()))
        self.response = dict(settings=[self.row], revision=0, commands=[], subscriptionOrigin="https://sub.example")
        self.origin.return_value = self.response

    def mock(self, obj, name, **kwargs):
        mocked = patch.object(obj, name, **kwargs)
        self.addCleanup(mocked.stop)
        return mocked.start()

    def test_legacy_links_and_keys_survive_without_reload(self):
        before = vpn.State()
        old = Path(vpn.WEB, self.sub["token"])
        body = old.read_bytes()
        vpn.sync_agent()
        vpn.sync_agent()
        after = vpn.State()
        self.assertEqual(after.sub_url(after.subs[0]), before.sub_url(self.sub))
        self.assertEqual(after.links(after.subs[0]), before.links(self.sub))
        self.assertEqual(after.subs[0]["creds"], self.sub["creds"])
        self.assertEqual(after.subs[0]["nodes"], ["Local"])
        self.assertEqual(old.read_bytes(), body)
        self.reload.assert_not_called()
        upload = json.dumps(self.origin.call_args[0][2])
        for secret in ["private", "socks-password", "socks-user", "internal"]:
            self.assertNotIn(secret, upload)

    def test_reorder_and_peer_usage_skip_validation_for_unchanged_running_config(self):
        vpn.sync_agent()
        vpn.run.reset_mock()
        self.row["peerBytes"] = 1200
        vpn.sync_agent()
        vpn.State().reorder(["Remote", "Local"])
        self.assertEqual(vpn.State().subs[0]["peer_bytes"], 1200)
        self.assertEqual(vpn.State().nodes[0]["name"], "Remote")
        vpn.run.assert_not_called()
        self.reload.assert_not_called()
        vpn.State().commit(restart=True)
        self.assertEqual(vpn.run.call_count, 1)
        self.reload.assert_called_once_with(True)

    def test_agent_acknowledges_duplicate_commands_without_replaying(self):
        change = self.mock(vpn.Panel, "change", side_effect=[None, vpn.Fail("test")])
        command = dict(id="A", method="POST", path="nodes-order")
        self.response["commands"] = [command, command, dict(command, id="B")]
        self.assertTrue(vpn.sync_agent())
        self.assertFalse(vpn.sync_agent())
        self.assertEqual(change.call_count, 2)
        self.assertEqual(self.origin.call_args[0][2]["done"], ["A"])
        self.assertEqual(self.origin.call_args[0][2]["failed"], ["B"])
        self.response["commands"] = []
        self.assertFalse(vpn.sync_agent())
        self.assertEqual(vpn.load(vpn.AGENT_PATH)["done"], [])
        self.assertEqual(vpn.load(vpn.AGENT_PATH)["failed"], [])

    def test_report_exposes_automatic_naming_without_proxy_credentials(self):
        st = vpn.State()
        st.nodes[0].update(auto=True)
        st.nodes[1].update(cc="JP", auto=True)
        st.auto_names()
        report = vpn.agent_report(st, {})
        self.assertEqual([(n["auto"], n["base"], n["name"]) for n in report["nodes"]],
                         [(True, "Japan", "Japan-1"), (True, "Japan", "Japan-2")])
        self.assertNotIn("socks-password", json.dumps(report))
        st.nodes[1].update(auto=False, cc="")
        node = vpn.agent_report(st, {})["nodes"][1]
        self.assertEqual((node["auto"], node["base"]), (False, "Proxy"))

    def test_agent_prompt_followup_and_periodic_health(self):
        self.mock(vpn, "HEALTH", new=vpn.Health())
        health = self.mock(vpn, "sample_health")
        self.mock(vpn, "sync_agent", side_effect=[True, False, False])
        self.mock(vpn.time, "monotonic", return_value=100)
        wait = self.mock(vpn.time, "sleep", side_effect=[None, None, KeyboardInterrupt()])
        with self.assertRaises(KeyboardInterrupt):
            vpn.cmd_agent()
        self.assertEqual([c[0][0] for c in wait.call_args_list], [1, 15, 15])
        health.assert_called_once()

    def test_agent_backs_off_and_recovers_while_health_still_runs(self):
        self.mock(vpn, "HEALTH", new=vpn.Health())
        health = self.mock(vpn, "sample_health")
        self.mock(sys, "stderr", new=io.StringIO())
        self.mock(vpn, "sync_agent", side_effect=[OSError(), OSError(), OSError(), False])
        self.mock(vpn.time, "monotonic", return_value=10)
        wait = self.mock(vpn.time, "sleep", side_effect=[None, None, None, KeyboardInterrupt()])
        with self.assertRaises(KeyboardInterrupt):
            vpn.cmd_agent()
        self.assertEqual([c[0][0] for c in wait.call_args_list], [15, 30, 60, 15])
        health.assert_called_once()

    def test_missing_import_cannot_delete_keys(self):
        before = Path(vpn.SUBS_PATH).read_bytes()
        self.response["settings"] = []
        with self.assertRaises(vpn.Fail):
            vpn.sync_agent()
        self.assertEqual(before, Path(vpn.SUBS_PATH).read_bytes())
        self.reload.assert_not_called()

    def test_command_rename_preserves_keys_and_bad_command_does_not_block_queue(self):
        self.response["commands"] = [
            dict(id="bad", method="DELETE", path="nodes/Local"),
            dict(id="next", method="POST", path="nodes/Local", body=dict(name="Renamed")),
        ]
        vpn.sync_agent()
        config = vpn.load(vpn.AGENT_PATH)
        self.assertEqual(config["failed"], ["bad"])
        self.assertEqual(config["done"], ["next"])
        self.response["commands"] = []
        vpn.sync_agent()
        self.assertEqual(vpn.State().subs[0]["creds"]["Renamed"], self.sub["creds"]["Local"])

    def test_rotation_withdraws_old_url_and_changes_credentials(self):
        vpn.sync_agent()
        self.row["token"] = vpn.secrets.token_hex(16)
        vpn.sync_agent()
        self.assertFalse(Path(vpn.WEB, self.sub["token"]).exists())
        self.assertNotEqual(vpn.State().subs[0]["creds"], self.sub["creds"])

    def test_paid_period_carries_once_and_ignores_calendar_rollover(self):
        first = 1796083200  # December 1, 2026 UTC
        term = first + 12 * 86400 + 123
        end = term + 30 * 86400
        vpn.save_json(vpn.USAGE_PATH, dict(subs={"all": dict(up=8, down=2, start="2026-12-01")}))
        self.row.update(bytes=15, peerBytes=5, period=term, termStart=term, termEnd=end, carryFrom=first)
        vpn.sync_agent()
        st = vpn.State()
        usage = vpn.load_usage()
        rec = vpn.sub_usage(st.subs[0], usage, vpn.datetime.date(2027, 1, 1))
        self.assertEqual((rec["up"], rec["down"]), (8, 2))
        self.assertTrue(vpn.over_quota(st.subs[0], usage))
        self.assertEqual(vpn.agent_report(st, {})["links"][0]["period"], term)
        self.row.update(period=end, termStart=end, termEnd=end + 30 * 86400, peerBytes=0, carryFrom=None)
        vpn.sync_agent()
        report = vpn.agent_report(vpn.State(), {})["links"][0]
        self.assertEqual((report["used"], report["period"]), (0, end))

    def test_prepaid_rollover_before_next_heartbeat(self):
        usage = {"subs": {}}
        sub = dict(id="demo", term_start=100, term_end=86499, expires=172899, peer_bytes=30)
        with patch.object(vpn.time, "time", return_value=86498):
            vpn.sub_usage(sub, usage)["up"] = 10
            self.assertEqual(vpn.peer_usage(sub), 30)
        with patch.object(vpn.time, "time", return_value=86499):
            rec = vpn.sub_usage(sub, usage)
            self.assertEqual((rec["term"], rec["up"], vpn.peer_usage(sub)), (86499, 0, 0))
            rec["up"] = 5
            sub.update(term_start=86499, term_end=172899)
            self.assertEqual(vpn.sub_usage(sub, usage)["up"], 5)

    def test_remote_usage_and_reset(self):
        now = vpn.datetime.datetime.now(vpn.datetime.timezone.utc).date().replace(day=1).isoformat()
        vpn.save_json(vpn.USAGE_PATH, dict(subs={"all": dict(up=8, down=2, start=now)}))
        self.row.update(bytes=15, peerBytes=5)
        vpn.sync_agent()
        self.assertFalse(vpn.State().config()["inbounds"])
        self.row.update(epoch=1, peerBytes=0)
        vpn.sync_agent()
        self.assertTrue(vpn.State().config()["inbounds"])
        self.assertEqual(vpn.agent_report(vpn.State(), {})["links"][0]["used"], 0)

    def test_peer_devices_live_only_in_runtime_lease(self):
        self.row.update(remote=["192.0.2.1"], limit=1)
        vpn.sync_agent()
        self.assertNotIn("192.0.2.1", Path(vpn.SUBS_PATH).read_text())
        guard, now = vpn.Guard(), time.time()
        guard.reload()
        close = set()
        guard.limit_devices(now, {"all": [(now, "a", "192.0.2.1"), (now, "b", "192.0.2.2")]}, close)
        self.assertEqual(close, {"b"})
        close.clear()
        guard.limit_devices(now + 151, {"all": [(now+151, "b", "192.0.2.2")]}, close)
        self.assertFalse(close)

    def test_probe_bytes_never_enter_customer_usage(self):
        self.nodes.append(dict(name="Tunnel", cc="NL", wg={"private_key": WG_PRIVATE}))
        vpn.save_json(vpn.N_PATH, self.nodes)
        guard = vpn.Guard()
        guard.reload()
        now = time.time()
        guard.last_flush, guard.over = now, set()
        self.mock(guard.api, "connections", side_effect=[
            {'connections': [], 'uploadTotal': 0, 'downloadTotal': 0},
            {'connections': [
                dict(id='p', rule='auth_user=probe/Local', upload=100, download=200),
                dict(id='s', rule='auth_user=speed/Local', upload=50, download=80),
                dict(id='c', rule='auth_user=all:Local', upload=7, download=9),
            ], 'uploadTotal': 157, 'downloadTotal': 289},
            {'connections': [], 'uploadTotal': 180, 'downloadTotal': 350},
        ])
        close = self.mock(guard.api, 'close')
        for step in range(3):
            guard.tick(now + step)
        close.assert_not_called()
        self.assertEqual(guard.used(self.sub), (7, 9))
        self.assertEqual(guard.unattributed, [173, 341])

    def test_short_lived_probe_bytes_are_not_assigned_to_customers(self):
        self.nodes.append(dict(name="Tunnel", cc="NL", wg={"private_key": WG_PRIVATE}))
        vpn.save_json(vpn.N_PATH, self.nodes)
        guard = vpn.Guard()
        guard.reload()
        now = time.time()
        guard.last_flush, guard.over = now, set()
        self.mock(guard.api, "connections", side_effect=[
            {"connections": [], "uploadTotal": 0, "downloadTotal": 0},
            {"connections": [dict(id="p", rule="auth_user=probe/Tunnel", upload=100, download=200)],
             "uploadTotal": 100, "downloadTotal": 200},
            {"connections": [dict(id="c", rule="auth_user=all:Local", upload=7, download=9)],
             "uploadTotal": 107, "downloadTotal": 209},
        ])
        for step in range(3):
            guard.tick(now + step)
        self.assertEqual(guard.used(self.sub), (7, 9))
        self.assertEqual(guard.unattributed, [100, 200])

    def test_only_measured_traffic_is_charged_and_persisted_per_sample(self):
        vpn.State().add_sub("Other")
        other = vpn.State().subs[1]["id"]
        guard, now = vpn.Guard(), time.time()
        guard.reload()
        guard.last_flush, guard.over = now, set()
        self.mock(guard.api, "connections", side_effect=[
            dict(connections=[]),
            dict(connections=[dict(id="a", rule="auth_user=all:Local", upload=5, download=8),
                              dict(id="b", rule="auth_user=" + other + ":Local", upload=3, download=2)],
                 uploadTotal=78, downloadTotal=100),
            dict(connections=[], uploadTotal=88, downloadTotal=115),
        ])
        guard.tick(now)
        live = guard.tick(now + 1)
        self.assertEqual(live["unattributed"], [70, 90])
        self.assertFalse(guard.pending)
        saved = vpn.load_usage()["subs"]
        self.assertEqual((saved["all"]["up"], saved["all"]["down"]), (5, 8))
        self.assertEqual((saved[other]["up"], saved[other]["down"]), (3, 2))
        vpn.save_json(vpn.GUARD_STATUS, dict(time=now, ok=True, subs={"all": dict(used=2)}))
        self.assertEqual(vpn.agent_report(vpn.State(), {})["links"][0]["used"], 13)
        self.assertEqual(guard.tick(now + 2)["unattributed"], [80, 105])
        self.assertEqual(vpn.load_usage()["subs"], saved)

    def test_reused_connection_and_counter_restart_do_not_reassign_bytes(self):
        guard, now = vpn.Guard(), time.time()
        guard.reload()
        guard.last_flush, guard.over = now, set()
        self.mock(guard.api, "connections", side_effect=[
            dict(connections=[dict(id="c", rule="auth_user=" + owner, upload=up, download=down)])
            for owner, up, down in [("probe/Local", 7, 9), ("all:Local", 20, 30),
                                    ("all:Local", 2, 3), ("all:Local", 5, 7)]
        ])
        for i in range(4):
            guard.tick(now + i)
        self.assertEqual(guard.used(self.sub), (3, 4))

    def test_manual_reset_during_flush_invalidates_live_and_pending_usage(self):
        guard = vpn.Guard()
        guard.reload()
        guard.pending["all"] = [8, 9]
        guard.conns["a"] = [8, 9, time.time(), "all"]
        vpn.save_json(vpn.GUARD_STATUS, dict(time=time.time(), ok=True, subs={"all": dict(used=17)}))
        vpn.State().reset_usage("all")
        guard.flush(refresh=False)
        self.assertEqual(guard.used(self.sub), (0, 0))
        self.assertIsNone(guard.conns["a"][0])
        self.assertEqual(vpn.agent_report(vpn.State(), {})["links"][0]["used"], 0)

    def test_fleet_epoch_change_between_sample_and_save(self):
        vpn.sync_agent()
        guard = vpn.Guard()
        guard.reload()
        guard.pending["all"] = [19, 25]
        self.row["epoch"] += 1
        vpn.sync_agent()
        guard.flush(refresh=False)
        rec = vpn.load_usage()["subs"]["all"]
        self.assertEqual((rec["epoch"], rec["up"], rec["down"]), (1, 0, 0))
        self.assertFalse(guard.pending)

    def test_rollover_does_not_carry_pending_traffic_into_new_period(self):
        guard = vpn.Guard()
        with patch.object(vpn, "period_start", return_value=vpn.datetime.date(2026, 1, 1)):
            guard.reload()
            guard.pending["all"] = [8, 9]
        with patch.object(vpn, "period_start", return_value=vpn.datetime.date(2026, 2, 1)):
            guard.flush(refresh=False)
        rec = vpn.load_usage()["subs"]["all"]
        self.assertEqual((rec["start"], rec["up"], rec["down"]), ("2026-02-01", 0, 0))

    def test_failed_usage_save_retries_once_without_duplicate_charges(self):
        guard = vpn.Guard()
        guard.reload()
        guard.pending["all"] = [8, 9]
        with patch.object(vpn, "save_json", side_effect=OSError("full")):
            with self.assertRaises(OSError):
                guard.flush(refresh=False)
        self.assertEqual(guard.pending, {"all": [8, 9]})
        guard.flush(refresh=False)
        guard.flush(refresh=False)
        self.assertEqual(guard.used(self.sub), (8, 9))
        self.assertFalse(guard.pending)

    def test_graceful_stop_saves_pending_bytes(self):
        guard = vpn.Guard()
        guard.reload()
        handlers = {}

        def request_stop(now):
            guard.pending["all"] = [11, 7]
            handlers[vpn.signal.SIGTERM](vpn.signal.SIGTERM, None)
            return {"ok": True}

        self.mock(vpn, "Guard", return_value=guard)
        self.mock(vpn.signal, "signal", side_effect=handlers.__setitem__)
        self.mock(guard, "tick", side_effect=request_stop)
        vpn.cmd_guard()
        self.assertFalse(guard.pending)
        self.assertEqual(guard.used(self.sub), (11, 7))

    def test_expired_keys_are_removed(self):
        self.row.update(expires=int(time.time()) - 1)
        vpn.sync_agent()
        self.assertFalse(vpn.State().config()["inbounds"])
        guard = vpn.Guard()
        guard.reload()
        close = set()
        guard.limit_devices(time.time(), {"all": [(0, "a", "192.0.2.1")]}, close)
        self.assertEqual(close, {"a"})

    def test_managed_install_does_not_need_web_directory_or_caddy(self):
        self.server["agent_only"] = True
        vpn.save_json(vpn.S_PATH, self.server)
        vpn.save_json(vpn.SUBS_PATH, [])
        self.row.update(id="new", all=True, selection="initial", legacy=False)
        with patch.object(vpn, "WEB", str(self.base / "missing")):
            vpn.sync_agent()
            state = vpn.State()
            self.assertEqual(state.subs[0]["nodes"], ["Local", "Remote"])
            self.assertTrue(state.sub_url(state.subs[0]).startswith("https://sub.example/s/"))

    def test_wireguard_config(self):
        parsed = vpn.parse_wg(WG_TEXT.replace("wg.example.test", "[2001:db8::1]")
                              .replace("10.0.0.2/32", "10.0.0.2, fd00::2").replace("\n", "\r\n"))
        endpoint = vpn.wg_endpoint("out-Test", parsed)
        self.assertEqual(endpoint["address"], ["10.0.0.2/32", "fd00::2/128"])
        self.assertEqual(endpoint["mtu"], 1380)
        self.assertEqual(endpoint["peers"], [dict(address="2001:db8::1", port=51820, public_key=WG_PUBLIC,
                         pre_shared_key=WG_PSK, allowed_ips=["0.0.0.0/0", "::/0"], persistent_keepalive_interval=20)])
        self.assertNotIn("private comment", json.dumps(parsed))
        for old, new in [(WG_PRIVATE, "bad"), (WG_PUBLIC, "bad"), (WG_PSK, "bad"),
                         ("/32", "/33"), ("10.0.0.1", "bad"), ("51820", "0"), ("51820", "65536"),
                         ("wg.example.test", "bad..host"), ("wg.example.test", "2001:db8::1"),
                         ("1380", "999"), ("= 20\n", "= -1\n"), ("0.0.0.0/0", "10.0.0.0/8"),
                         ("[Peer]", "[Peer]\n[Peer]"), ("[Peer]", "PostUp = something\n[Peer]"),
                         ("[Interface]", "#" * 65536 + "\n[Interface]")]:
            with self.assertRaises(vpn.Fail) as err:
                vpn.parse_wg(WG_TEXT.replace(old, new))
            self.assertNotIn(WG_PRIVATE, str(err.exception))

    def test_wireguard_lifecycle_and_report(self):
        self.mock(vpn, "probe_port", return_value=19097)
        self.mock(vpn, "wg_trial", return_value=WG_INFO)
        self.mock(vpn.os, "geteuid", return_value=0)
        output = self.mock(sys, "stdout", new=io.StringIO())
        path = self.base / "provider.conf"
        path.write_text(WG_TEXT)
        vpn.sync_agent()
        original = vpn.State().config()
        vpn.main(["vpn", "wg", "add", str(path), "Tunnel"])
        vpn.main(["vpn", "wg", "list"])
        vpn.cmd_list()
        self.assertIn("Tunnel (WireGuard)", output.getvalue())
        vpn.sync_agent()
        st = vpn.State()
        self.assertEqual(st.subs[0]["nodes"], ["Local", "Tunnel"])
        self.assertEqual(st.subs[0]["creds"]["Local"], self.sub["creds"]["Local"])
        conf = st.config()
        self.assertEqual(conf["outbounds"], original["outbounds"])
        self.assertEqual(conf["endpoints"][0]["tag"], "out-Tunnel")
        self.assertEqual(conf["dns"]["servers"][1]["detour"], "out-Tunnel")
        self.assertEqual(conf["dns"]["servers"][1]["server"], "10.0.0.1")
        probe = conf["inbounds"][-1]
        self.assertEqual((probe["listen"], probe["listen_port"]), ("127.0.0.1", 19097))
        self.assertEqual(probe["users"], [dict(username="probe/Tunnel", password=st.s["probe_secret"])])
        for who in ("all:Tunnel", "probe/Tunnel"):
            self.assertIn(dict(auth_user=[who], outbound="out-Tunnel"), conf["route"]["rules"])
        self.assertIn(dict(auth_user=["all:Tunnel", "probe/Tunnel"], action="resolve", server="dns-Tunnel",
                           strategy="ipv4_only"), conf["route"]["rules"])
        for file in (vpn.S_PATH, vpn.SB_CONF, vpn.N_PATH):
            self.assertEqual(Path(file).stat().st_mode & 0o777, 0o600)
        report = self.origin.call_args[0][2]
        self.assertTrue(report["capabilities"]["wireguard"])
        self.assertEqual([n["kind"] for n in report["nodes"]], ["direct", "socks5", "wireguard"])
        self.assertIs(report["nodes"][-1]["wg"], True)
        exposed = json.dumps([report, st.public(), output.getvalue()]) + Path(vpn.WEB, self.sub["token"]).read_text()
        for secret in (WG_PRIVATE, WG_PUBLIC, WG_PSK, "10.0.0.1", "wg.example.test", "[Interface]",
                       "private comment", st.s["probe_secret"], "probe/Tunnel"):
            self.assertNotIn(secret, exposed)
        for name in ("Remote", "Local"):
            with self.assertRaises(vpn.Fail):
                vpn.cmd_wg(["remove", name])
            with self.assertRaises(vpn.Fail):
                vpn.cmd_wg(["replace", name, str(path)])
        with self.assertRaises(vpn.Fail):
            vpn.Panel.change(st, "POST", ["nodes", "Tunnel"], {"proxy": "other:1234:user:pass"})
        with patch.object(sys, "stdin", io.StringIO(WG_TEXT.replace("51820", "51821"))):
            vpn.main(["vpn", "wg", "replace", "Tunnel", "-"])
        after = vpn.State()
        self.assertEqual(after.node("Tunnel")["wg"]["peer"]["port"], 51821)
        self.assertEqual(after.links(after.subs[0]), st.links(st.subs[0]))
        vpn.main(["vpn", "wg", "remove", "Tunnel"])
        after = vpn.State()
        self.assertNotIn("probe_secret", after.s)
        self.assertEqual(after.config(), original)
        self.assertEqual(after.subs[0]["creds"], self.sub["creds"])

    def test_wireguard_trial_is_private_bounded_and_cleaned(self):
        self.mock(vpn, "probe_port", return_value=19097)
        self.mock(vpn.socket, "create_connection")
        proc = self.mock(vpn.subprocess, "Popen").return_value
        proc.poll.return_value = None
        proc.wait.side_effect = [vpn.subprocess.TimeoutExpired("trial", 2), 0]

        def check(cmd, stdin, timeout):
            path, = self.base.glob(".wgtrial.*/config.json")
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            conf = vpn.load(path)
            user, = conf["inbounds"][0]["users"]
            self.assertIn(user["password"], stdin)
            self.assertNotIn(user["password"], str(cmd))
            self.assertIn("127.0.0.1:19097", cmd)
            self.assertEqual(cmd[cmd.index("--noproxy") + 1], "")
            self.assertIn(dict(auth_user=["probe/trial"], outbound="out-trial"), conf["route"]["rules"])
            self.assertTrue(0 < timeout <= 15)
            return 0, json.dumps(WG_INFO), ""

        vpn.run.side_effect = check
        self.assertEqual(vpn.wg_trial(vpn.parse_wg(WG_TEXT), 100), WG_INFO)
        proc.kill.assert_called_once()
        self.assertFalse(list(self.base.glob(".wgtrial.*")))
        proc.wait.side_effect = None
        with patch.object(vpn.time, "monotonic", side_effect=[1, 17]), self.assertRaises(vpn.Fail):
            vpn.wg_trial(vpn.parse_wg(WG_TEXT))
        self.assertFalse(list(self.base.glob(".wgtrial.*")))

    def test_wireguard_failure_keeps_installed_state(self):
        self.mock(vpn, "probe_port", return_value=19097)
        vpn.State().add_wg("Tunnel", vpn.parse_wg(WG_TEXT), WG_INFO)
        self.reload.reset_mock()
        files = [Path(p) for p in (vpn.S_PATH, vpn.N_PATH, vpn.SUBS_PATH, vpn.SB_CONF)]
        original = [p.read_bytes() for p in files]
        self.mock(vpn.socket, "create_connection")
        proc = self.mock(vpn.subprocess, "Popen").return_value
        proc.poll.return_value = None
        for exit_code in (28, 0):
            vpn.run.side_effect = [(exit_code, json.dumps(WG_INFO), ""), (1, "", WG_PRIVATE)]
            with patch.object(sys, "stdin", io.StringIO(WG_TEXT.replace("51820", "51821"))):
                with self.assertRaises(vpn.Fail) as err:
                    vpn.cmd_wg(["replace", "Tunnel", "-"])
            self.assertNotIn(WG_PRIVATE, str(err.exception))
            self.assertEqual([p.read_bytes() for p in files], original)
            self.assertFalse(list(self.base.glob(".wgtrial.*")))
            self.reload.assert_not_called()

    def test_wireguard_health_speed_and_exit_checks_use_local_probe(self):
        self.mock(vpn, "probe_port", return_value=19097)
        self.mock(vpn, "HEALTH", new=vpn.Health())
        self.mock(vpn.ClashAPI, "delay", return_value=10)
        vpn.State().add_wg("Tunnel", vpn.parse_wg(WG_TEXT), WG_INFO)
        st = vpn.State()
        vpn.run.side_effect = [(0, "204 0.055", ""), (0, "200 0.034", ""), (0, "200 200000 0 2 1", ""),
                               (0, "200 0 300000 2 1", ""), (0, json.dumps(WG_INFO), ""), (0, "", "")]
        vpn.run.reset_mock()
        vpn.sample_health(st)
        self.assertEqual(vpn.HEALTH.report(["Tunnel"])[0]["samples"][0][1:], [1, 55])
        with patch.object(vpn.SPEED, "start", return_value="") as start:
            vpn.speed_command({"done": [], "failed": []}, dict(id="test", body=dict(node="Tunnel")))
            result = vpn.speed_test(start.call_args[0][0])
        self.assertEqual(result, dict(down=1600000, up=2400000, latency=34, problem=""))
        self.assertIn(WG_INFO["ip"], st.test_node("Tunnel"))
        for args, _ in vpn.run.call_args_list[:5]:
            self.assertIn("127.0.0.1:19097", args[0])
            self.assertNotIn(st.s["probe_secret"], str(args[0]))
            self.assertIn("probe/Tunnel:" + st.s["probe_secret"], args[1])

    def test_agent_requires_https_origin(self):
        # Validate using the real function, without resolving any address.
        for value in ["http://example.test", "https://a@example.test", "https://example.test/path"]:
            with self.assertRaises(vpn.Fail):
                original_request(value, "register", {})


original_request = vpn.agent_request
if __name__ == "__main__":
    unittest.main()
