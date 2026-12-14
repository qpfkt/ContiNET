#!/bin/sh
# ContiNET setup.sh: turn a server into a VPN with subscription links and a web panel.
#   sing-box serves VLESS-Reality (TCP) and Hysteria2 (UDP): one node for the server itself,
#   plus one per SOCKS5 proxy country. Caddy serves the links and the panel over HTTPS.
#   Installs the "vpn" command for later changes.
# Run as root:  sh setup.sh      Safe to run again: keys, links and countries are kept.
# For Debian and Ubuntu.

# ---- Settings. Blank means automatic. ------------------------------------------------------
# Managed mode: CONTINET_CONTROL=https://ADMIN_DOMAIN sh setup.sh
# The enrollment code is prompted privately. Existing installations are backed up
# and retain Caddy solely to keep their original subscription URLs alive.
CONTINET_CONTROL="${CONTINET_CONTROL:-}"
export CONTINET_CONTROL
SERVER_NAME=""          # this server's name in your app (blank: the country it's in, e.g. Japan)
PANEL="yes"             # web panel for adding countries and links: yes or no
PANEL_PASSWORD=""       # blank: setup makes one up and shows it (see it again with: vpn panel)
# SOCKS5 proxies to add, one per line: host:port:user:pass  or  user:pass@host:port
# Each is named after the country it exits in: USA, or USA-1 and USA-2 for two in the same country.
# To pick a name instead, write Name=proxy. Blank: setup asks you.
# Don't share or commit a copy of this file with real proxies in it.
PROXIES='
'
PROXY_LIMIT=""          # most connections each proxy allows at once (its "threads"), e.g. 100; blank: no limit
# NordVPN proxies: your service credentials (Nord Account > NordVPN > Set up NordVPN manually) and the
# places to add, from: nl se us amsterdam stockholm atlanta chicago dallas los-angeles new-york phoenix
NORD_USER=""
NORD_PASS=""
NORD_PLACES=""          # e.g. "amsterdam, stockholm, los-angeles"
REALITY_SNI="www.microsoft.com"   # the site the normal (VLESS) link looks like
HY2="yes"               # also make Hysteria2 (UDP) links: yes or no
HY2_SNI="bing.com"
VLESS_PORT=443          # TCP
HY2_PORT=443            # UDP
SUB_PORT=8443           # TCP: subscription links and panel (HTTPS)
SUB_HTTP_PORT=80        # TCP: needed for the free HTTPS certificate; keep it 80
PANEL_PORT=8099         # local only, behind Caddy; change it only if something else uses it
API_PORT=8098           # local only: how the guard sees and closes connections; change it only if it's taken
SUB_DOMAIN=""           # blank: <ip>.sslip.io
PUBLIC_IP=""            # blank: detected
BBR="yes"               # faster TCP: yes or no
# --------------------------------------------------------------------------------------------

# Started with sh? Carry on in bash.
if [ -z "${BASH_VERSION:-}" ]; then
  [ -f "$0" ] || { echo "Save this script to a file first, then run: sh setup.sh"; exit 1; }
  exec bash "$0" "$@"
fi
set -euo pipefail

say() { printf '\n== %s ==\n' "$*"; }
die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
VPN=/usr/local/bin/vpn

[ "$(id -u)" -eq 0 ] || die "Run as root first: sudo -i"
command -v apt-get >/dev/null 2>&1 && [ -d /run/systemd/system ] || die "This script is for Debian and Ubuntu."
for v in PANEL HY2 BBR; do
  case "${!v}" in yes|no) ;; *) die "$v must be yes or no." ;; esac
done
for v in VLESS_PORT HY2_PORT SUB_PORT SUB_HTTP_PORT PANEL_PORT API_PORT; do
  [[ "${!v}" =~ ^[0-9]+$ ]] && [ "${!v}" -ge 1 ] && [ "${!v}" -le 65535 ] || die "$v must be a port number (1-65535)."
  printf -v "$v" '%d' "$((10#${!v}))"
done
[ "$(printf '%s\n' "$VLESS_PORT" "$SUB_PORT" "$SUB_HTTP_PORT" "$PANEL_PORT" "$API_PORT" | sort -u | wc -l)" -eq 5 ] ||
  die "VLESS_PORT, SUB_PORT, SUB_HTTP_PORT, PANEL_PORT and API_PORT must all be different."
[ -z "$PROXY_LIMIT" ] || [[ "$PROXY_LIMIT" =~ ^[0-9]+$ ]] || die "PROXY_LIMIT must be a number, like 100, or blank."
case "$(uname -m)" in x86_64|amd64|aarch64|arm64|armv7l|armv6l|ppc64le|riscv64|s390x) ;;
  *) die "This CPU type ($(uname -m)) isn't supported." ;; esac

existing=no
if [ -f /etc/vpn/agent.json ] && [ -z "$CONTINET_CONTROL" ]; then
  die "This server is managed. Run setup again with CONTINET_CONTROL set."
fi
if [ -n "$CONTINET_CONTROL" ]; then
  [[ "$CONTINET_CONTROL" =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?/?$ ]] || die "Set CONTINET_CONTROL to an HTTPS origin."
  PANEL=no
  if [ -f /etc/vpn/server.json ]; then
    existing=yes
    if [ -f /etc/vpn/agent.json ]; then
      python3 -c 'import json,sys; sys.exit(json.load(open("/etc/vpn/agent.json"))["origin"]!=sys.argv[1].rstrip("/"))' "$CONTINET_CONTROL" ||
        die "Already enrolled with a different controller."
    fi
    [ -f /etc/vpn/subs.json ] && [ -f /etc/vpn/nodes.json ] && [ -x "$VPN" ] ||
      die "Update the legacy standalone installer before moving to managed mode."
    say "Backing up the installed VPN before migration"
    mkdir -p /var/backups
    backup=$(mktemp -d /var/backups/continet.XXXXXXXX)
    paths=(etc/vpn usr/local/bin/vpn)
    for item in /etc/vpn-web /var/www/vpn-sub /etc/systemd/system/vpn-*.service; do
      [ ! -e "$item" ] || paths+=("${item#/}")
    done
    (umask 077; tar -czf "$backup/state.tar.gz" -C / "${paths[@]}")
    echo "Backup saved in $backup"
  fi
fi

say "Setting up ContiNET: installing what's needed"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null || die "apt-get update failed. Check the server's internet connection."
apt-get install -y -qq curl openssl tar ca-certificates python3 qrencode iproute2 >/dev/null ||
  die "Couldn't install curl, openssl, tar, ca-certificates, python3, qrencode and iproute2."
python3 -c 'import sys; sys.exit(sys.version_info < (3, 6))' 2>/dev/null || die "This needs Python 3.6 or newer."

say "Installing the vpn command"
mkdir -p /usr/local/bin
cat > "$VPN.new" <<'VPN_PY_EOF'
#!/usr/bin/env python3
# ContiNET: the vpn command and web panel for this VPN server.
# sing-box serves VLESS-Reality (TCP) and Hysteria2 (UDP). Caddy serves the subscription links
# and the panel over HTTPS. Installed by setup.sh; everything it knows lives in /etc/vpn.
import base64
import collections
import datetime
import fcntl
import getpass
import grp
import hashlib
import io
import hmac
import http.server
import ipaddress
import json
import math
import os
import pwd
import re
import secrets
import shutil
import signal
import socket
import socketserver
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import uuid

VERSION = "1.1.0"  # ContiNET
D = "/etc/vpn"
S_PATH, N_PATH, SUBS_PATH = D + "/server.json", D + "/nodes.json", D + "/subs.json"
SB_CONF, CERT, KEY, LOCK = D + "/sing-box.json", D + "/cert.pem", D + "/key.pem", D + "/.lock"
FIRST_PW, USAGE_PATH = D + "/.panel-first-password", D + "/usage.json"
FLEET_SEATS = "/run/vpn-guard/fleet.json"  # live devices only; never store client addresses in /etc
GUARD_STATUS = "/run/vpn-guard/status.json"  # live numbers from the guard, for the panel
WEB = "/var/www/vpn-sub"
CADDYFILE = "/etc/vpn-web/Caddyfile"
BIN = "/usr/local/bin"
SB, CADDY = BIN + "/sing-box", BIN + "/caddy"
USER, WEB_USER = "vpn", "vpn-web"
SVC_SB, SVC_CADDY, SVC_PANEL, SVC_GUARD = "vpn-sing-box", "vpn-caddy", "vpn-panel", "vpn-guard"
NAME_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9 -]{0,22}[A-Za-z0-9])?$")
TOKEN_RE = re.compile(r"^[0-9a-f]{32}$")
BAD_PROXY = "That doesn't look like host:port:user:pass or user:pass@host:port."
GIB = 1024 ** 3
# The guard: near a country's thread limit (FREE_AT) it closes the connections idle longest, down to
# FREE_TO. Only connections idle IDLE_MIN seconds go (IDLE_MIN_FULL once at the limit). A device keeps
# its place on a link while it's in use; after SEAT_IDLE quiet seconds a new device can take it.
FREE_AT, FREE_TO, IDLE_MIN, IDLE_MIN_FULL, SEAT_IDLE, FLUSH_EVERY = 0.8, 0.7, 20, 5, 10, 15
RULE_USER = re.compile(r"auth_user=\[?([^\s\]]+)")
NON_CUSTOMER_SID = re.compile(r"^(?:probe|speed)/")
WG_KEY_RE = re.compile(r"^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$")
WG_MAX_CONFIG = 65536
AGENT_INTERVAL, AGENT_ACK_INTERVAL = 15, 1
# Health samples the agent sends the control plane: once every HEALTH_EVERY seconds it asks sing-box
# how long a request through each node takes. Each probe has a strict timeout, a whole round is capped
# by HEALTH_BUDGET, and only the last HEALTH_SAMPLES results for at most HEALTH_NODES nodes are kept,
# in memory only. The probe url is a fixed constant; where traffic goes is never recorded.
HEALTH_EVERY, HEALTH_TIMEOUT, HEALTH_BUDGET = 300, 2.0, 10.0
HEALTH_SAMPLES, HEALTH_NODES = 12, 32
HEALTH_URL = "https://cp.cloudflare.com/generate_204"  # sing-box ignores a plain http url here
# A speed test measures one node on a background thread: at most SPEED_SECS seconds and SPEED_DOWN_CAP
# bytes down plus SPEED_UP_CAP bytes up, through one fixed public endpoint. Only aggregate numbers
# (bit/s, milliseconds, when) are kept, so a result can't carry addresses, destinations or secrets.
SPEED_SECS, SPEED_DOWN_CAP, SPEED_UP_CAP = 5, 25 * 1000 * 1000, 10 * 1000 * 1000
SPEED_DOWN, SPEED_UP = "https://speed.cloudflare.com/__down?bytes=%d", "https://speed.cloudflare.com/__up"
# A server backup contains only local VPN state. The agent identity is deliberately excluded: restoring
# a data archive must never enroll a server as another agent.
BACKUP_FILES = ("server.json", "nodes.json", "subs.json", "usage.json", "cert.pem", "key.pem",
                ".panel-first-password")
BACKUP_MAX_FILE = 16 * 1024 * 1024


def backup_paths():
    return {"server.json": S_PATH, "nodes.json": N_PATH, "subs.json": SUBS_PATH,
            "usage.json": USAGE_PATH, "cert.pem": CERT, "key.pem": KEY,
            ".panel-first-password": FIRST_PW}


SPEED_FORMAT = "%{http_code} %{size_download} %{size_upload} %{time_total} %{time_pretransfer}"
SPEED_LATENCY_TIMEOUT, SPEED_MIN_BYTES, SPEED_KEEP = 3.0, 100000, 8
# NordVPN's SOCKS5 proxies (port 1080). Nord keeps each of these names pointed at a working server.
NORD_SOCKS = [dict(zip(("id", "host", "cc", "city"), x)) for x in (
    ("nl", "nl.socks.nordhold.net", "NL", ""),
    ("amsterdam", "amsterdam.nl.socks.nordhold.net", "NL", "Amsterdam"),
    ("se", "se.socks.nordhold.net", "SE", ""),
    ("stockholm", "stockholm.se.socks.nordhold.net", "SE", "Stockholm"),
    ("us", "us.socks.nordhold.net", "US", ""),
    ("atlanta", "atlanta.us.socks.nordhold.net", "US", "Atlanta"),
    ("chicago", "chicago.us.socks.nordhold.net", "US", "Chicago"),
    ("dallas", "dallas.us.socks.nordhold.net", "US", "Dallas"),
    ("los-angeles", "los-angeles.us.socks.nordhold.net", "US", "Los Angeles"),
    ("new-york", "new-york.us.socks.nordhold.net", "US", "New York"),
    ("phoenix", "phoenix.us.socks.nordhold.net", "US", "Phoenix"))]
NORD_BY_HOST = {x["host"]: x for x in NORD_SOCKS}


class Fail(Exception):
    """A problem to show the person as-is."""


# ---------------------------------------------------------------- small helpers

def run(cmd, inp=None, timeout=60):
    try:
        p = subprocess.run(cmd, input=inp, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           universal_newlines=True, timeout=timeout)
    except FileNotFoundError:
        return 127, "", "%s is not installed" % cmd[0]
    except subprocess.TimeoutExpired:
        return 124, "", "timed out"
    return p.returncode, p.stdout, p.stderr


def ids(user, group=None):
    return pwd.getpwnam(user).pw_uid, grp.getgrnam(group or user).gr_gid


def load(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        if default is None:
            raise Fail("Not set up yet. Run setup.sh first.")
        return default


def write_file(path, text, mode=0o600, owner=(USER, USER)):
    """Replace a file in one step, so readers never see half of it."""
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".tmp.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.chmod(tmp, mode)
        if os.geteuid() == 0 and owner:
            os.chown(tmp, *ids(*owner))
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def save_json(path, data):
    write_file(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


class Locked:
    """One change at a time, whether it comes from the panel or the vpn command."""

    def __enter__(self):
        self.fd = os.open(LOCK, os.O_RDONLY | os.O_CREAT, 0o644)
        fcntl.flock(self.fd, fcntl.LOCK_EX)
        return self

    def __exit__(self, *exc):
        fcntl.flock(self.fd, fcntl.LOCK_UN)
        os.close(self.fd)


def flag(cc):
    cc = cc or ""
    if not re.fullmatch(r"[A-Z]{2}", cc):
        return ""
    return "".join(chr(0x1F1E6 + ord(c) - 65) for c in cc)


def hostport(host, port):
    return "[%s]:%s" % (host, port) if ":" in host else "%s:%s" % (host, port)


def clean_name(text):
    text = re.sub(r"\s+", " ", re.sub(r"[^A-Za-z0-9 -]", "", text or ""))
    return text.strip(" -")[:24].strip(" -")


# What countries are called in the app, by the code ipinfo.io gives for where an IP is.
COUNTRIES = dict(x.split(" ", 1) for x in (
    "AD Andorra|AE UAE|AF Afghanistan|AG Antigua|AI Anguilla|AL Albania|AM Armenia|AO Angola|AQ Antarctica|"
    "AR Argentina|AS American Samoa|AT Austria|AU Australia|AW Aruba|AX Aland Islands|AZ Azerbaijan|BA Bosnia|"
    "BB Barbados|BD Bangladesh|BE Belgium|BF Burkina Faso|BG Bulgaria|BH Bahrain|BI Burundi|BJ Benin|"
    "BL Saint Barthelemy|BM Bermuda|BN Brunei|BO Bolivia|BQ Bonaire|BR Brazil|BS Bahamas|BT Bhutan|"
    "BV Bouvet Island|BW Botswana|BY Belarus|BZ Belize|CA Canada|CC Cocos Islands|CD DR Congo|"
    "CF Central Africa|CG Congo|CH Switzerland|CI Ivory Coast|CK Cook Islands|CL Chile|CM Cameroon|CN China|"
    "CO Colombia|CR Costa Rica|CU Cuba|CV Cape Verde|CW Curacao|CX Christmas Island|CY Cyprus|CZ Czechia|"
    "DE Germany|DJ Djibouti|DK Denmark|DM Dominica|DO Dominican Republic|DZ Algeria|EC Ecuador|EE Estonia|"
    "EG Egypt|EH Western Sahara|ER Eritrea|ES Spain|ET Ethiopia|FI Finland|FJ Fiji|FK Falkland Islands|"
    "FM Micronesia|FO Faroe Islands|FR France|GA Gabon|GB UK|GD Grenada|GE Georgia|GF French Guiana|"
    "GG Guernsey|GH Ghana|GI Gibraltar|GL Greenland|GM Gambia|GN Guinea|GP Guadeloupe|GQ Equatorial Guinea|"
    "GR Greece|GS South Georgia|GT Guatemala|GU Guam|GW Guinea-Bissau|GY Guyana|HK Hong Kong|HM Heard Island|"
    "HN Honduras|HR Croatia|HT Haiti|HU Hungary|ID Indonesia|IE Ireland|IL Israel|IM Isle of Man|IN India|"
    "IO Chagos Islands|IQ Iraq|IR Iran|IS Iceland|IT Italy|JE Jersey|JM Jamaica|JO Jordan|JP Japan|KE Kenya|"
    "KG Kyrgyzstan|KH Cambodia|KI Kiribati|KM Comoros|KN Saint Kitts|KP North Korea|KR South Korea|KW Kuwait|"
    "KY Cayman Islands|KZ Kazakhstan|LA Laos|LB Lebanon|LC Saint Lucia|LI Liechtenstein|LK Sri Lanka|"
    "LR Liberia|LS Lesotho|LT Lithuania|LU Luxembourg|LV Latvia|LY Libya|MA Morocco|MC Monaco|MD Moldova|"
    "ME Montenegro|MF Saint Martin|MG Madagascar|MH Marshall Islands|MK North Macedonia|ML Mali|MM Myanmar|"
    "MN Mongolia|MO Macao|MP Northern Marianas|MQ Martinique|MR Mauritania|MS Montserrat|MT Malta|"
    "MU Mauritius|MV Maldives|MW Malawi|MX Mexico|MY Malaysia|MZ Mozambique|NA Namibia|NC New Caledonia|"
    "NE Niger|NF Norfolk Island|NG Nigeria|NI Nicaragua|NL Netherlands|NO Norway|NP Nepal|NR Nauru|NU Niue|"
    "NZ New Zealand|OM Oman|PA Panama|PE Peru|PF French Polynesia|PG Papua New Guinea|PH Philippines|"
    "PK Pakistan|PL Poland|PM Saint Pierre|PN Pitcairn|PR Puerto Rico|PS Palestine|PT Portugal|PW Palau|"
    "PY Paraguay|QA Qatar|RE Reunion|RO Romania|RS Serbia|RU Russia|RW Rwanda|SA Saudi Arabia|"
    "SB Solomon Islands|SC Seychelles|SD Sudan|SE Sweden|SG Singapore|SH Saint Helena|SI Slovenia|"
    "SJ Svalbard|SK Slovakia|SL Sierra Leone|SM San Marino|SN Senegal|SO Somalia|SR Suriname|SS South Sudan|"
    "ST Sao Tome|SV El Salvador|SX Sint Maarten|SY Syria|SZ Eswatini|TC Turks and Caicos|TD Chad|"
    "TF French Southern|TG Togo|TH Thailand|TJ Tajikistan|TK Tokelau|TL Timor-Leste|TM Turkmenistan|"
    "TN Tunisia|TO Tonga|TR Turkey|TT Trinidad and Tobago|TV Tuvalu|TW Taiwan|TZ Tanzania|UA Ukraine|"
    "UG Uganda|UM US Minor Islands|US USA|UY Uruguay|UZ Uzbekistan|VA Vatican|VC Saint Vincent|VE Venezuela|"
    "VG Virgin Islands UK|VI US Virgin Islands|VN Vietnam|VU Vanuatu|WF Wallis and Futuna|WS Samoa|XK Kosovo|"
    "YE Yemen|YT Mayotte|ZA South Africa|ZM Zambia|ZW Zimbabwe").split("|"))


def country_name(cc):
    cc = (cc or "").upper()
    return COUNTRIES.get(cc) or (cc if re.fullmatch(r"[A-Z]{2}", cc) else "")


def node_base(node):
    """Use one naming rule for automatic names and the operator preview."""
    return country_name(node.get("cc")) or ("Server" if node.get("direct") else "WireGuard" if node.get("wg") else "Proxy")


def parse_proxy(text):
    """host:port:user:pass or user:pass@host:port (an optional socks5:// in front is fine)."""
    s = (text or "").strip()
    for pre in ("socks5h://", "socks5://", "socks://"):
        if s.lower().startswith(pre):
            s = s[len(pre):]
            break
    if "@" in s:
        cred, addr = s.rsplit("@", 1)
        user, _, pw = cred.partition(":")
        if addr.startswith("["):
            host, _, port = addr[1:].partition("]:")
        else:
            host, _, port = addr.rpartition(":")
    else:
        parts = s.split(":", 3)
        if len(parts) < 4:
            raise Fail(BAD_PROXY)
        host, port, user, pw = parts
    if not host or not port.isdigit() or not 1 <= int(port) <= 65535 or not user or not pw:
        raise Fail(BAD_PROXY)
    return {"host": host, "port": int(port), "user": user, "pass": pw}


def curl_quote(s):
    return s.replace("\\", "\\\\").replace('"', '\\"')


def exit_info(node, timeout=15):
    """Where traffic through this node comes out: {'ip', 'country', 'org', ...} or None."""
    rc, out, _ = probe_curl(node, "https://ipinfo.io/json", ["-f", "--max-filesize", "16384"], timeout)
    if rc:
        return None
    try:
        info = json.loads(out)
        if not isinstance(info, dict) or not isinstance(info.get("ip"), str):
            return None
        ipaddress.ip_address(info["ip"])
    except ValueError:
        return None
    if not re.fullmatch("[A-Z]{2}", str(info.get("country", ""))):
        info.pop("country", None)
    if not isinstance(info.get("org"), str):
        info.pop("org", None)
    return info


def parse_wg(text):
    """Parse one provider WireGuard config, retaining credentials only in server-local state."""
    if (not isinstance(text, str) or len(text) > WG_MAX_CONFIG or re.search(r"[\x00\ud800-\udfff]", text)
            or len(text.encode()) > WG_MAX_CONFIG):
        raise Fail("Use a WireGuard config of at most 64 KiB.")
    sections, section = {}, None
    for raw in text.splitlines():
        line = re.split(r"[#;]", raw, maxsplit=1)[0].strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1].strip().lower()
            if section not in ("interface", "peer") or section in sections:
                raise Fail("Use exactly one [Interface] and one [Peer].")
            sections[section] = {}
            continue
        key, sep, value = line.partition("=")
        key, value = key.strip().lower(), value.strip()
        if not section or not sep or not key or not value:
            raise Fail("Invalid WireGuard setting.")
        if key in ("preup", "postup", "predown", "postdown"):
            raise Fail("WireGuard command hooks are unsupported.")
        fields = sections[section]
        if key in fields:
            if key not in ("address", "dns", "allowedips"):
                raise Fail("Duplicate WireGuard setting.")
            value = fields[key] + "," + value
        fields[key] = value
    interface, peer = sections.get("interface", {}), sections.get("peer", {})
    if not interface or not peer:
        raise Fail("Use exactly one [Interface] and one [Peer].")
    for key in (interface.get("privatekey", ""), peer.get("publickey", ""), peer.get("presharedkey")):
        if key is not None and (not WG_KEY_RE.fullmatch(key) or key == "A" * 43 + "="):
            raise Fail("Missing or invalid WireGuard key.")
    try:
        addresses = [ipaddress.ip_interface(a.strip()) for a in interface.get("address", "").split(",")]
        dns = [ipaddress.ip_address(d.strip()) for d in interface.get("dns", "").split(",") if d.strip()]
        allowed = [ipaddress.ip_network(a.strip()) for a in peer.get("allowedips", "0.0.0.0/0,::/0").split(",")]
        if "%" in interface.get("address", "") + interface.get("dns", ""):
            raise ValueError()
    except ValueError:
        raise Fail("Invalid WireGuard Address, DNS or AllowedIPs.") from None
    families = {a.version for a in addresses}
    if not families.issubset({a.version for a in allowed if not a.prefixlen}):
        raise Fail("Use a full-tunnel WireGuard config with a default route for each tunnel address family.")
    resolver = next((str(d) for d in dns if d.version in families), None)
    if dns and not resolver:
        raise Fail("WireGuard DNS needs a matching tunnel address family.")
    host, _, port = peer.get("endpoint", "").rpartition(":")
    try:
        if host.startswith("[") and host.endswith("]") and "%" not in host:
            host = str(ipaddress.IPv6Address(host[1:-1]))
        elif re.fullmatch(r"[0-9.]+", host):
            host = str(ipaddress.IPv4Address(host))
        elif len(host) > 253 or not all(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", part)
                                        for part in host.split(".")):
            raise ValueError()
    except ValueError:
        raise Fail("Invalid WireGuard Endpoint. Use host:port or [IPv6]:port.") from None

    def number(value, low, high):
        if not re.fullmatch("[0-9]{1,5}", value) or not low <= int(value) <= high:
            raise Fail("Invalid WireGuard port, MTU or keepalive.")
        return int(value)

    return {"private_key": interface["privatekey"], "address": [str(a) for a in addresses],
            "dns": resolver or ("1.1.1.1" if 4 in families else "2606:4700:4700::1111"),
            "mtu": number(interface["mtu"], 1280, 9000) if "mtu" in interface else 0,
            "peer": {"host": host, "port": number(port, 1, 65535), "public_key": peer["publickey"],
                     "psk": peer.get("presharedkey", ""),
                     "keepalive": number(peer.get("persistentkeepalive", "25"), 0, 65535)}}


def wg_endpoint(tag, wg):
    peer = {"address": wg["peer"]["host"], "port": wg["peer"]["port"],
            "public_key": wg["peer"]["public_key"], "allowed_ips": ["0.0.0.0/0", "::/0"],
            "persistent_keepalive_interval": wg["peer"]["keepalive"]}
    if wg["peer"].get("psk"):
        peer["pre_shared_key"] = wg["peer"]["psk"]
    endpoint = {"type": "wireguard", "tag": tag, "address": wg["address"],
                "private_key": wg["private_key"], "peers": [peer]}
    if wg.get("mtu"):
        endpoint["mtu"] = wg["mtu"]
    return endpoint


def wg_probe(s, name):
    return {"name": name, "host": "127.0.0.1", "port": s["probe_port"],
            "user": "probe/" + name, "pass": s["probe_secret"]}


def via(s, node):
    return wg_probe(s, node["name"]) if node.get("wg") else node


def wg_config(conf, s, nodes, users):
    """Live and trial tunnels use the same authenticated loopback inbound and DNS routing."""
    probes, dns = [], [{"type": "local", "tag": "local"}]
    rules = conf["route"]["rules"]
    conf["endpoints"] = []
    for node in nodes:
        name, wg = node["name"], node["wg"]
        tag, server = "out-" + name, "dns-" + name
        probe = wg_probe(s, name)
        probes.append({"username": probe["user"], "password": probe["pass"]})
        conf["endpoints"].append(wg_endpoint(tag, wg))
        dns.append({"type": "udp", "tag": server, "server": wg["dns"], "detour": tag})
        who = [u for u, _, country in users if country == name] + [probe["user"]]
        resolve = {"auth_user": who, "action": "resolve", "server": server}
        if all(":" not in address for address in wg["address"]):
            resolve["strategy"] = "ipv4_only"
        elif all(":" in address for address in wg["address"]):
            resolve["strategy"] = "ipv6_only"
        rules.extend([resolve, {"auth_user": [probe["user"]], "outbound": tag}])
    conf["inbounds"].append({"type": "socks", "tag": "probe-in", "listen": "127.0.0.1",
                             "listen_port": s["probe_port"], "users": probes})
    rules.append({"inbound": ["probe-in"], "action": "reject"})
    conf["dns"] = {"servers": dns, "final": "local", "independent_cache": True}
    conf["route"]["default_domain_resolver"] = "local"


def probe_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wg_trial(wg, timeout=15):
    """One deadline covers readiness and HTTPS. Never relay engine output or config values."""
    deadline = time.monotonic() + min(15, max(1, timeout))
    s = dict(probe_port=probe_port(), probe_secret=secrets.token_hex(32))
    conf = {"log": {"disabled": True}, "inbounds": [], "outbounds": [{"type": "direct", "tag": "direct"}],
            "route": {"rules": [{"action": "sniff"}], "final": "direct"}}
    wg_config(conf, s, [{"name": "trial", "wg": wg}], [])
    with tempfile.TemporaryDirectory(dir=D, prefix=".wgtrial.") as tmp:
        path = os.path.join(tmp, "config.json")
        write_file(path, json.dumps(conf), 0o600, None)
        proc = subprocess.Popen([SB, "run", "-c", path, "-D", tmp], stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            while time.monotonic() < deadline - 0.5:
                if proc.poll() is not None:
                    raise Fail("WireGuard trial could not start. Check sing-box WireGuard support.")
                try:
                    with socket.create_connection(("127.0.0.1", s["probe_port"]), timeout=0.2):
                        break
                except OSError:
                    time.sleep(0.1)
            else:
                raise Fail("WireGuard trial timed out. Nothing changed.")
            info = exit_info(wg_probe(s, "trial"), deadline - time.monotonic())
            if not info or proc.poll() is not None:
                raise Fail("WireGuard trial received no valid exit response. Nothing changed.")
            return info
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=2)


def socks_login_ok(host, port, user, pw, timeout=10):
    """True if a SOCKS5 proxy accepts this login, False if it refuses it, None if it can't be reached."""
    try:
        with socket.create_connection((host, int(port)), timeout=timeout) as c:
            c.sendall(b"\x05\x01\x02")
            if c.recv(2) != b"\x05\x02":
                return None
            u, w = user.encode(), pw.encode()
            c.sendall(b"\x01" + bytes([len(u)]) + u + bytes([len(w)]) + w)
            return c.recv(2)[1:2] == b"\x00"
    except (OSError, ValueError, IndexError):
        return None


def nord_label(place):
    country = country_name(place["cc"])
    return place["city"] or "%s, any server" % country


def fmt_exit(info):
    if not info:
        return ""
    return " ".join(x for x in (info.get("ip"), info.get("country"), info.get("org")) if x)


def new_cred():
    return {"uuid": str(uuid.uuid4()), "hy2": secrets.token_hex(16)}


def parse_count(value, what, top):
    """None leaves a limit as it is, blank/0/off removes it, otherwise a whole number from 1 to top."""
    if value is None:
        return None
    t = str(value).strip().lower()
    if t in ("", "0", "off", "none", "no"):
        return 0
    if not t.isdigit() or not 1 <= int(t) <= top:
        raise Fail("%s is a whole number from 1 to %d (or off)." % (what, top))
    return int(t)


def parse_gb(value):
    """A monthly data amount in GB, like 50 or 0.5 (None: leave it, blank/0/off: no limit)."""
    if value is None:
        return None
    t = str(value).strip().lower().replace(" ", "")
    for unit in ("gib", "gb", "g"):
        if t.endswith(unit):
            t = t[:-len(unit)]
            break
    if t in ("", "0", "off", "none", "no"):
        return 0
    try:
        gb = float(t)
    except ValueError:
        gb = -1
    if not 0.01 <= gb <= 1000000:
        raise Fail("Data per month is a number of GB, like 50 or 0.5 (or off).")
    return round(gb, 2)


def fmt_bytes(n):
    n, units, i = float(n), ("B", "KB", "MB", "GB", "TB"), 0
    while n >= 1024 and i < len(units) - 1:
        n, i = n / 1024, i + 1
    return ("%d %s" if i == 0 else "%.1f %s") % (n, units[i])


def period_start(day, today=None):
    """The date the current monthly period began, for a reset on this day of the month (1-28)."""
    today = today or datetime.date.today()
    day = min(max(int(day or 1), 1), 28)
    if today.day >= day:
        return today.replace(day=day)
    return (today.replace(day=1) - datetime.timedelta(days=1)).replace(day=day)


def next_reset(start):
    return start.replace(year=start.year + 1, month=1) if start.month == 12 else start.replace(month=start.month + 1)


def load_usage():
    usage = load(USAGE_PATH, {})
    usage.setdefault("subs", {})
    return usage


def utc_day(timestamp):
    return datetime.datetime.fromtimestamp(timestamp, datetime.timezone.utc).date().isoformat()


def active_term(sub):
    # An early purchase extends expiry. Honor its known boundary even between heartbeats.
    end = sub.get("term_end")
    if end and end < sub.get("expires", 0) and time.time() >= end:
        return end
    return sub.get("term_start")


def sub_usage(sub, usage, today=None):
    """Managed terms use the exact paid boundary. Shared links retain monthly counters."""
    if "selection" in sub and today is None:
        today = datetime.datetime.now(datetime.timezone.utc).date()
    term = active_term(sub)
    start = utc_day(term) if term else period_start(sub.get("reset_day", 1), today).isoformat()
    rec = usage["subs"].setdefault(sub["id"], {})
    epoch = sub.get("epoch", 0)
    if (term and term == sub.get("term_start") and "term" not in rec and sub.get("carry_from")
            and rec.get("start") == utc_day(sub["carry_from"])):
        # Adopt the existing calendar counter once, without granting extra data.
        rec.update(start=start, term=term)
    if rec.get("start") != start or rec.get("epoch", 0) != epoch or rec.get("term") != term:
        rec.clear()
        rec.update(start=start, up=0, down=0, epoch=epoch)
        if term:
            rec.update(term=term, generation=term)
    return rec


def expired(sub, now=None):
    return sub.get("disabled") or 0 < sub.get("expires", 0) <= (time.time() if now is None else now)


def peer_usage(sub):
    if sub.get("term_start"):
        return sub.get("peer_bytes", 0) if active_term(sub) == sub["term_start"] else 0
    start = datetime.datetime.now(datetime.timezone.utc).date()
    if sub.get("peer_period") == period_start(sub.get("reset_day", 1), start).isoformat():
        return sub.get("peer_bytes", 0)
    return 0


def over_quota(sub, usage):
    rec = sub_usage(sub, usage)
    return bool(sub.get("quota_gb")) and rec["up"] + rec["down"] + peer_usage(sub) >= sub["quota_gb"] * GIB


# ---------------------------------------------------------------- services

def svc(action, name):
    """start, stop, restart, enable, disable or active (is it running?) for a systemd service."""
    cmd = ["systemctl", "is-active", "--quiet", name] if action == "active" else ["systemctl", action, name]
    return run(cmd)[0] == 0


def svc_logs(name):
    return run(["journalctl", "-u", name, "-n", "30", "--no-pager"])[1]


def singbox_pids():
    """sing-box processes that belong to this VPN (they run as the vpn user)."""
    try:
        uid = str(pwd.getpwnam(USER).pw_uid)
    except KeyError:
        return []
    pids = []
    for p in os.listdir("/proc"):
        if not p.isdigit():
            continue
        try:
            with open("/proc/%s/comm" % p) as f:
                if f.read().strip() != "sing-box":
                    continue
            with open("/proc/%s/status" % p) as f:
                for line in f:
                    if line.startswith("Uid:") and line.split()[1] == uid:
                        pids.append(int(p))
        except OSError:
            continue
    return pids


def reload_singbox(restart=False):
    pids = [] if restart else singbox_pids()
    if pids:
        # sing-box re-reads its config on SIGHUP, so the panel doesn't need root for this.
        for p in pids:
            os.kill(p, signal.SIGHUP)
        time.sleep(1.5)
        if singbox_pids():
            return "VPN updated."
    if os.geteuid() == 0:
        svc("enable", SVC_SB)
        svc("restart", SVC_SB)
        time.sleep(2)
        if svc("active", SVC_SB) and singbox_pids():
            return "VPN restarted."
        raise Fail("sing-box did not start:\n" + svc_logs(SVC_SB))
    raise Fail("The VPN service isn't running. On the server, run: vpn restart")


def sb_version():
    out = run([SB, "version"])[1].split()
    return out[2] if len(out) > 2 else "?"


# ---------------------------------------------------------------- state

def default_sub(s, nodes):
    """The first subscription. It keeps the keys an older install already handed out."""
    return {"id": "all", "name": "All countries", "token": s.get("subtok") or secrets.token_hex(16),
            "auto": True, "nodes": [n["name"] for n in nodes],
            "creds": {n["name"]: {"uuid": n.get("uuid") or str(uuid.uuid4()),
                                  "hy2": n.get("hy2") or secrets.token_hex(16)} for n in nodes}}


class State:
    def __init__(self):
        self.s = load(S_PATH)
        self.nodes = load(N_PATH)
        self.subs = load(SUBS_PATH, [])
        if not os.path.exists(SUBS_PATH):
            self.subs = [default_sub(self.s, self.nodes)]

    # -- lookups
    def node(self, name):
        for n in self.nodes:
            if n["name"] == name:
                return n
        raise Fail("No country called %s." % name)

    def direct(self):
        return next((n for n in self.nodes if n.get("direct")), {})

    def sub(self, key):
        for x in self.subs:
            if key in (x["id"], x["name"]):
                return x
        raise Fail("No subscription link called %s." % key)

    def server_name(self):
        return self.s.get("name") or self.direct().get("name") or "Server"

    def label(self, n):
        f = flag(n.get("cc"))
        return "%s %s" % (f, n["name"]) if f else n["name"]

    def title(self, sub):
        """What apps call a subscription: ContiNET, or ContiNET plus the link's name for the others."""
        return "ContiNET" if sub["id"] == "all" else "ContiNET " + sub["name"]

    def sub_url(self, sub):
        if self.s.get("subscription_origin") and not sub.get("legacy"):
            return self.s["subscription_origin"] + "/s/" + sub["token"]
        return "https://%s:%s/%s" % (self.s["subdomain"], self.s.get("sub_port", 8443), sub["token"])

    def panel_url(self):
        return "https://%s:%s/%s/" % (self.s["subdomain"], self.s.get("sub_port", 8443), self.s["panel_token"])

    def check_name(self, name, old=None):
        if not NAME_RE.match(name or ""):
            raise Fail("Names can use letters, numbers, spaces and -, up to 24 characters.")
        if name != old and any(n["name"] == name for n in self.nodes):
            raise Fail("%s already exists." % name)

    # -- building blocks
    def sync_sub(self, sub, wanted):
        """Set which countries a link has (kept in country order), with fresh keys for new ones."""
        names = [n["name"] for n in self.nodes if n["name"] in wanted]
        sub["creds"] = {k: v for k, v in sub["creds"].items() if k in names}
        for k in names:
            sub["creds"].setdefault(k, new_cred())
        sub["nodes"] = names

    def rename(self, old, new):
        self.node(old)["name"] = new
        for sub in self.subs:
            sub["nodes"] = [new if x == old else x for x in sub["nodes"]]
            if old in sub["creds"]:
                sub["creds"][new] = sub["creds"].pop(old)
        if self.direct().get("name") == new:
            self.s["name"] = new

    def auto_names(self):
        """Countries with automatic names are called after where they exit: Japan, USA, and USA-1, USA-2
        (top to bottom) when several exit in the same country. Custom names stay as they are."""
        taken = {n["name"] for n in self.nodes if not n.get("auto")}
        groups = collections.OrderedDict()
        for n in self.nodes:
            if n.get("auto"):
                base = node_base(n)
                groups.setdefault(base, []).append(n)
        wanted = []
        for base, group in groups.items():
            if len(group) == 1 and base not in taken:
                wanted.append((group[0], base))
                continue
            i = 0
            for n in group:
                i += 1
                while "%s-%d" % (base, i) in taken:
                    i += 1
                wanted.append((n, "%s-%d" % (base, i)))
        moves = [(n, n["name"], new) for n, new in wanted if n["name"] != new]
        for k, (n, old, new) in enumerate(moves):  # in two steps, so USA-1 and USA-2 can swap
            self.rename(old, "\x00%d" % k)
        for k, (n, old, new) in enumerate(moves):
            self.rename("\x00%d" % k, new)
        self.renamed = [(old, new) for _, old, new in moves if not old.startswith("\x00")]

    def said_renames(self):
        moved = getattr(self, "renamed", [])
        return "".join(" %s is now called %s." % (old, new) for old, new in moved)

    def config(self):
        s = self.s
        usage = load_usage()
        users = []  # (sing-box user name, keys, country)
        for sub in sorted(self.subs, key=lambda x: x["id"]):
            if expired(sub) or over_quota(sub, usage):
                continue
            for name in sorted(sub["nodes"]):
                users.append(("%s:%s" % (sub["id"], name), sub["creds"][name], name))
        inbounds = []
        if users:
            inbounds.append({
                "type": "vless", "tag": "reality-in", "listen": "::", "listen_port": s.get("vless_port", 443),
                "users": [{"name": u, "uuid": c["uuid"], "flow": "xtls-rprx-vision"} for u, c, _ in users],
                "tls": {"enabled": True, "server_name": s["sni"],
                        "reality": {"enabled": True, "handshake": {"server": s["sni"], "server_port": 443},
                                    "private_key": s["priv"], "short_id": [s["sid"]]}}})
            if s.get("hy2", True):
                inbounds.append({
                    "type": "hysteria2", "tag": "hy2-in", "listen": "::", "listen_port": s.get("hy2_port", 443),
                    "users": [{"name": u, "password": c["hy2"]} for u, c, _ in users],
                    "tls": {"enabled": True, "alpn": ["h3"], "certificate_path": CERT, "key_path": KEY}})
        proxies = sorted((n for n in self.nodes if not n.get("direct") and not n.get("wg")), key=lambda n: n["name"])
        wgs = sorted(self.wg_nodes(), key=lambda n: n["name"])
        outbounds = [{"type": "socks", "tag": "out-" + n["name"], "server": n["host"], "server_port": n["port"],
                      "version": "5", "username": n["user"], "password": n["pass"]} for n in proxies]
        outbounds.append({"type": "direct", "tag": "direct"})
        rules = [{"action": "sniff"}, {"protocol": "quic", "action": "reject"}]
        conf = {"log": {"level": "warn"}, "inbounds": inbounds, "outbounds": outbounds,
                "route": {"rules": rules, "final": "direct"}}
        if wgs:
            wg_config(conf, s, wgs, users)
        # One rule per user, so the guard can tell from a connection's rule which link it belongs to.
        for u, _, name in sorted(users, key=lambda x: (x[2], x[0])):
            rules.append({"auth_user": [u], "outbound": "direct" if self.node(name).get("direct") else "out-" + name})
        if s.get("api_secret"):  # the guard reads and closes connections through this, on 127.0.0.1 only
            conf["experimental"] = {"clash_api": {"external_controller": "127.0.0.1:%d" % s.get("api_port", 8098),
                                                  "secret": s["api_secret"]}}
        return conf

    def links(self, sub, only=None):
        s = self.s
        host = "[%s]" % s["ip"] if ":" in s["ip"] else s["ip"]
        out = []
        for n in self.nodes:
            if n["name"] not in sub["nodes"] or (only and n["name"] != only):
                continue
            c, lb = sub["creds"][n["name"]], self.label(n)
            out.append("vless://%s@%s:%s?encryption=none&flow=xtls-rprx-vision&security=reality&sni=%s"
                       "&fp=chrome&pbk=%s&sid=%s&type=tcp#%s"
                       % (c["uuid"], host, s.get("vless_port", 443), s["sni"], s["pub"], s["sid"],
                          urllib.parse.quote(lb, safe="")))
            if s.get("hy2", True):
                out.append("hysteria2://%s@%s:%s/?sni=%s&insecure=1#%s"
                           % (c["hy2"], host, s.get("hy2_port", 443), s["hy2_sni"],
                              urllib.parse.quote(lb + "-HY2", safe="")))
        return out

    def userinfo(self, sub, usage):
        """The Subscription-Userinfo header that apps like Shadowrocket show: data used, the monthly
        allowance and, as "expire", the day it resets. Only links with a data limit send it."""
        if not sub.get("quota_gb"):
            return ""
        rec = sub_usage(sub, usage)
        start = datetime.datetime.strptime(rec["start"], "%Y-%m-%d").date()
        return "upload=%d; download=%d; total=%d; expire=%d" % (
            rec["up"], rec["down"] + peer_usage(sub), int(sub["quota_gb"] * GIB), sub.get("term_end") or int(time.mktime(next_reset(start).timetuple())))

    def write_subs(self, usage=None):
        if self.s.get("agent_only"):
            return
        usage = usage or load_usage()
        keep = set()
        for sub in self.subs:
            if not sub.get("legacy", True) or expired(sub):
                continue
            title = self.title(sub)
            # REMARKS= names the subscription in Shadowrocket; other apps read the headers below.
            text = "REMARKS=%s\n" % title + "".join(line + "\n" for line in self.links(sub))
            plain = re.fullmatch(r"[A-Za-z0-9 ._-]+", title)
            heads = [("Profile-Title", title if plain else "base64:" + base64.b64encode(title.encode()).decode()),
                     ("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(title, safe=""))]
            info = self.userinfo(sub, usage)
            if info:
                heads.append(("Subscription-Userinfo", info))
            # Caddy serves these files as templates, so this part turns into response headers.
            head = "".join('{{.RespHeader.Set "%s" "%s"}}' % kv for kv in heads)
            write_file(os.path.join(WEB, sub["token"]), head + base64.b64encode(text.encode()).decode(), 0o640,
                       (USER, WEB_USER))
            keep.add(sub["token"])
        for f in os.listdir(WEB):  # links that were deleted or replaced
            if TOKEN_RE.match(f) and f not in keep:
                os.unlink(os.path.join(WEB, f))

    def save(self):
        save_json(S_PATH, self.s)
        save_json(N_PATH, self.nodes)
        save_json(SUBS_PATH, self.subs)
        self.write_subs()

    def commit(self, restart=False):
        """Check the new sing-box config, then save everything and apply it."""
        self.auto_names()
        conf = json.dumps(self.config(), indent=2) + "\n"
        # A peer usage update or a change to the display order can leave the
        # active config identical. Avoid launching a validator under the guard
        # lock in that case. A stopped service or explicit restart still checks.
        if not restart:
            try:
                with open(SB_CONF, encoding="utf-8") as f:
                    same = f.read() == conf
            except OSError:
                same = False
            if same and singbox_pids():
                self.save()
                return "Saved."
        fd, tmp = tempfile.mkstemp(dir=D, prefix=".check.", suffix=".json")
        with os.fdopen(fd, "w") as f:
            f.write(conf)
        try:
            rc, out, err = run([SB, "check", "-c", tmp], timeout=15)
        finally:
            os.unlink(tmp)
        if rc != 0:
            if self.wg_nodes():
                raise Fail("sing-box rejected the WireGuard configuration. Nothing changed.")
            raise Fail("sing-box didn't accept the new config, so nothing changed:\n" + (err or out).strip())
        self.save()
        write_file(SB_CONF, conf)
        return reload_singbox(restart)

    # -- changes (each returns a message for the person)
    def add_node(self, name, proxy, limit=0):
        """Add a proxy country. Without a name it's named after the country it exits in."""
        name = (name or "").strip()
        if name:
            self.check_name(name)
        info = exit_info(proxy)
        node = dict(name=name or "\x00new", auto=not name, cc=(info or {}).get("country", ""), exit=fmt_exit(info),
                    **proxy)
        if limit:
            node["limit"] = limit
        self.nodes.append(node)
        for sub in self.subs:
            if sub.get("auto"):
                self.sync_sub(sub, sub["nodes"] + [node["name"]])
        self.commit()
        if info:
            return "Added %s. It exits in %s.%s" % (node["name"], country_name(info.get("country")) or "?",
                                                   self.said_renames())
        return ("Added %s, but its proxy didn't answer a test, so it has no country yet. Try Test later.%s"
                % (node["name"], self.said_renames()))

    def edit_node(self, name, new_name=None, proxy_text="", limit=None):
        """new_name: None leaves the name, "" goes back to the country's name, anything else is a custom name."""
        n, said = self.node(name), []
        limit = parse_count(limit, "A thread limit", 100000)
        if n.get("wg") and (proxy_text or limit):
            raise Fail("WireGuard countries have no SOCKS proxy or thread limit. Use vpn wg replace NAME FILE.")
        if limit is not None and limit != int(n.get("limit") or 0):
            if n.get("direct"):
                raise Fail("This server's own connection has no proxy, so it has no thread limit.")
            if limit:
                n["limit"] = limit
            else:
                n.pop("limit", None)
            said.append("At most %d threads at once." % limit if limit else "No thread limit.")
        if new_name is not None:
            new_name = str(new_name).strip()
            if not new_name and not n.get("auto"):
                n["auto"] = True
                said.append("Named after its country again.")
            elif new_name and new_name != name:
                self.check_name(new_name, name)
                self.rename(name, new_name)
                n["auto"] = False
                said.append("Renamed to %s." % new_name)
        if proxy_text:
            if n.get("direct"):
                raise Fail("This server's own connection has no proxy.")
            n.update(parse_proxy(proxy_text))
            info = exit_info(n)
            if info:
                n["cc"], n["exit"] = info.get("country", ""), fmt_exit(info)
            said.append("New proxy saved; the links stay the same." +
                        ("" if info else " It didn't answer a test yet."))
        if not said:
            return "Nothing changed."
        self.commit()
        return " ".join(said) + self.said_renames()

    def wg_nodes(self):
        return [n for n in self.nodes if n.get("wg")]

    def add_wg(self, name, wg, info):
        name = (name or "").strip()
        if name:
            self.check_name(name)
        if not self.wg_nodes():
            self.s.update(probe_secret=secrets.token_hex(32), probe_port=probe_port())
        node = dict(name=name or "\x00new", auto=not name, cc=info.get("country", ""),
                    exit=fmt_exit(info), wg=wg)
        self.nodes.append(node)
        for sub in self.subs:
            if sub.get("auto"):
                self.sync_sub(sub, sub["nodes"] + [node["name"]])
        self.commit()
        return "Added %s (WireGuard). It exits in %s.%s" % (
            node["name"], country_name(info.get("country")) or "?", self.said_renames())

    def replace_wg(self, name, wg, info):
        node = self.node(name)
        if not node.get("wg"):
            raise Fail("%s isn't a WireGuard country." % name)
        node.update(wg=wg, cc=info.get("country", ""), exit=fmt_exit(info))
        self.commit()
        return "%s has a new WireGuard config; its links stay the same. It exits in %s.%s" % (
            name, country_name(info.get("country")) or "?", self.said_renames())

    def remove_node(self, name):
        n = self.node(name)
        if n.get("direct"):
            raise Fail("This server's own connection can't be deleted. Untick it in a link instead.")
        self.nodes.remove(n)
        if n.get("wg") and not self.wg_nodes():
            self.s.pop("probe_secret", None)
            self.s.pop("probe_port", None)
        for sub in self.subs:
            self.sync_sub(sub, sub["nodes"])
        self.commit()
        return "Deleted %s.%s" % (name, self.said_renames())

    def reorder(self, names):
        if sorted(names) != sorted(n["name"] for n in self.nodes):
            raise Fail("The list changed meanwhile. Refresh the page and try again.")
        self.nodes.sort(key=lambda n: names.index(n["name"]))
        for sub in self.subs:
            self.sync_sub(sub, sub["nodes"])
        self.commit()
        return "Order saved. Refresh the subscription in your app to see it." + self.said_renames()

    def test_node(self, name):
        n = self.node(name)
        info = exit_info(via(self.s, n))
        if not info:
            n["exit"] = ""
            self.save()
            if n.get("wg"):
                return "%s did not answer through WireGuard." % name
            return "%s didn't answer. Check its proxy, or swap it with Edit." % name
        n["cc"], n["exit"] = info.get("country", ""), fmt_exit(info)
        self.commit()  # an automatic name follows the country
        return "%s exits at %s.%s" % (name, n["exit"], self.said_renames())

    def add_sub(self, name, nodes=None):
        name = (name or "").strip()
        if not 1 <= len(name) <= 40:
            raise Fail("Give the link a name of up to 40 characters.")
        if any(x["name"] == name for x in self.subs):
            raise Fail("There's already a link called %s." % name)
        sid = secrets.token_hex(3)
        while any(x["id"] == sid for x in self.subs):
            sid = secrets.token_hex(3)
        sub = {"id": sid, "name": name, "token": secrets.token_hex(16), "auto": False, "nodes": [], "creds": {}}
        self.sync_sub(sub, nodes if nodes is not None else [n["name"] for n in self.nodes])
        self.subs.append(sub)
        self.commit()
        return "Created the link %s." % name

    def edit_sub(self, key, changes):
        sub = self.sub(key)
        if "name" in changes:
            name = str(changes["name"]).strip()
            if not 1 <= len(name) <= 40:
                raise Fail("Give the link a name of up to 40 characters.")
            if any(x["name"] == name and x is not sub for x in self.subs):
                raise Fail("There's already a link called %s." % name)
            sub["name"] = name
        if "auto" in changes:
            sub["auto"] = bool(changes["auto"])
        if "nodes" in changes:
            wanted = [str(x) for x in changes["nodes"] or []]
            for w in wanted:
                self.node(w)
            self.sync_sub(sub, wanted)
        for key, value in (("devices", parse_count(changes.get("devices"), "Devices at once", 1000)),
                           ("quota_gb", parse_gb(changes.get("quota_gb"))),
                           ("reset_day", parse_count(changes.get("reset_day"), "The reset day", 28))):
            if value is None:
                continue
            if key == "reset_day" and (value or 1) != int(sub.get("reset_day") or 1):
                # Moving the reset day keeps what was used so far; the period just ends on the new day.
                usage = load_usage()
                if sub["id"] in usage["subs"]:
                    usage["subs"][sub["id"]]["start"] = period_start(value or 1).isoformat()
                    save_json(USAGE_PATH, usage)
            if value and not (key == "reset_day" and value == 1):
                sub[key] = value
            else:
                sub.pop(key, None)
        self.commit()
        return "Saved %s." % sub["name"]

    def nord_nodes(self):
        return [n for n in self.nodes if not n.get("direct") and n.get("host") in NORD_BY_HOST]

    def nord_login(self, user, pw):
        """Save NordVPN service credentials after checking them, and use them for every Nord country."""
        user, pw = (user or "").strip(), (pw or "").strip()
        if not user or not pw or len(user) > 255 or len(pw) > 255:
            raise Fail("Paste the username and password from Service credentials in your Nord Account.")
        ok = None
        for place in NORD_SOCKS[:5:2]:  # try a few, in case one is down
            ok = socks_login_ok(place["host"], 1080, user, pw)
            if ok is not None:
                break
        if ok is False:
            raise Fail("NordVPN refused those credentials. Copy them again from Service credentials (they're not "
                       "your Nord email and password).")
        if ok is None:
            raise Fail("Couldn't reach NordVPN's proxies to check the credentials. Try again in a minute.")
        self.s["nord"] = {"user": user, "pass": pw, "active": True}
        for n in self.nord_nodes():
            n.update(user=user, **{"pass": pw})
        self.commit()
        return "NordVPN accepted the credentials. Tick the places you want."

    def nord_activate(self, on):
        nord = self.s.setdefault("nord", {})
        nord["active"] = bool(on)
        if on:
            self.save()
            return "NordVPN proxies are on." if nord.get("user") else "Now add your NordVPN service credentials."
        gone = [n["name"] for n in self.nord_nodes()]
        self.nodes = [n for n in self.nodes if n["name"] not in gone]
        for sub in self.subs:
            self.sync_sub(sub, sub["nodes"])
        self.commit()
        return "NordVPN proxies are off." + (" Removed %s." % ", ".join(gone) if gone else "") + self.said_renames()

    def nord_place(self, place_id, on):
        place = next((x for x in NORD_SOCKS if x["id"] == place_id), None)
        if not place:
            raise Fail("NordVPN has no proxy called %s. The places are: %s." % (place_id, ", ".join(x["id"] for x in NORD_SOCKS)))
        nord = self.s.get("nord") or {}
        have = next((n for n in self.nord_nodes() if n["host"] == place["host"]), None)
        if not on:
            return self.remove_node(have["name"]) if have else "%s isn't added." % nord_label(place)
        if have:
            return "%s is already added, as %s." % (nord_label(place), have["name"])
        if not nord.get("user"):
            raise Fail("Add your NordVPN service credentials first.")
        nord["active"] = True
        return self.add_node("", {"host": place["host"], "port": 1080, "user": nord["user"], "pass": nord["pass"]})

    def reset_usage(self, key):
        sub = self.sub(key)
        usage = load_usage()
        rec = sub_usage(sub, usage)
        rec.update(up=0, down=0, generation=secrets.token_hex(8))
        save_json(USAGE_PATH, usage)
        self.commit()
        return "This month's data for %s is back to zero." % sub["name"]

    def remove_sub(self, key):
        sub = self.sub(key)
        self.subs.remove(sub)
        usage = load_usage()
        if usage["subs"].pop(sub["id"], None) is not None:
            save_json(USAGE_PATH, usage)
        self.commit()
        return "Deleted the link %s. Anyone using it has lost access." % sub["name"]

    def reset_sub(self, key):
        sub = self.sub(key)
        sub["token"], sub["creds"] = secrets.token_hex(16), {}
        self.sync_sub(sub, sub["nodes"])
        self.commit()
        return "%s has a new link and new keys. The old link no longer works." % sub["name"]

    def sub_public(self, x, usage):
        rec = sub_usage(x, usage)
        start = datetime.datetime.strptime(rec["start"], "%Y-%m-%d").date()
        return {"id": x["id"], "name": x["name"], "url": self.sub_url(x), "auto": bool(x.get("auto")),
                "nodes": x["nodes"], "devices": int(x.get("devices") or 0), "quota_gb": x.get("quota_gb") or 0,
                "reset_day": int(x.get("reset_day") or 1),
                "usage": {"up": rec["up"], "down": rec["down"], "used": rec["up"] + rec["down"],
                          "start": rec["start"], "reset": utc_day(x["term_end"]) if x.get("term_end") else next_reset(start).isoformat(),
                          "over": over_quota(x, usage)}}

    def public(self):
        s = self.s
        usage = load_usage()
        return {
            "server": {"name": self.server_name(), "flag": flag(self.direct().get("cc")), "ip": s["ip"],
                       "domain": s["subdomain"], "sni": s["sni"], "vless_port": s.get("vless_port", 443),
                       "hy2": s.get("hy2", True), "hy2_port": s.get("hy2_port", 443),
                       "sub_port": s.get("sub_port", 8443), "running": bool(singbox_pids()),
                       "version": sb_version(), "continet": VERSION, "first_password": os.path.exists(FIRST_PW)},
            "nodes": [{"name": n["name"], "direct": bool(n.get("direct")), "flag": flag(n.get("cc")),
                       "auto": bool(n.get("auto")), "country": country_name(n.get("cc")),
                       "host": n.get("host", ""), "port": n.get("port", ""), "exit": n.get("exit", ""),
                       "limit": int(n.get("limit") or 0), "wg": bool(n.get("wg")),
                       "nord": nord_label(NORD_BY_HOST[n["host"]]) if n.get("host") in NORD_BY_HOST else ""}
                      for n in self.nodes],
            "subs": [self.sub_public(x, usage) for x in self.subs],
            "nord": self.nord_public()}

    def nord_public(self):
        nord, added = self.s.get("nord") or {}, {n["host"]: n["name"] for n in self.nord_nodes()}
        return {"active": bool(nord.get("active") or added), "credentials": bool(nord.get("user")),
                "places": [{"id": x["id"], "label": nord_label(x), "flag": flag(x["cc"]), "city": x["city"],
                            "node": added.get(x["host"], "")} for x in NORD_SOCKS]}


# ---------------------------------------------------------------- guard

class ClashAPI:
    """sing-box's list of open connections (its Clash API), on 127.0.0.1 behind a secret."""

    def __init__(self, s):
        self.base = "http://127.0.0.1:%d" % int(s.get("api_port", 8098))
        self.auth = {"Authorization": "Bearer " + s.get("api_secret", "")}
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def connections(self):
        req = urllib.request.Request(self.base + "/connections", headers=self.auth)
        with self.opener.open(req, timeout=5) as r:
            return json.loads(r.read().decode("utf-8"))

    def close(self, cid):
        req = urllib.request.Request(self.base + "/connections/" + urllib.parse.quote(cid, safe=""),
                                     method="DELETE", headers=self.auth)
        self.opener.open(req, timeout=5).close()

    def delay(self, tag, timeout=2.0):
        """Milliseconds a request through this outbound takes, measured by sing-box itself, or None.
        sing-box only accepts an https url here and caps its own timeout at 32 seconds."""
        query = urllib.parse.urlencode({"url": HEALTH_URL, "timeout": min(30000, int(timeout * 1000))})
        req = urllib.request.Request(self.base + "/proxies/" + urllib.parse.quote(tag, safe="") + "/delay?" + query,
                                     headers=self.auth)
        with self.opener.open(req, timeout=timeout + 2) as r:
            ms = json.loads(r.read().decode("utf-8")).get("delay")
        return int(ms) if isinstance(ms, int) and ms > 0 else None


class Guard:
    """The vpn-guard service. Once a second it looks at every connection sing-box has open and:
    - near a country's thread limit, closes the connections that have sat idle longest (apps reopen
      them when they need them), so the proxy doesn't run out of threads;
    - keeps each link to its number of devices at once (a device is an IP address);
    - counts each link's data, and takes a link's keys out of sing-box when it runs out, until it resets.
    It writes live numbers for the panel to GUARD_STATUS. It never records where connections go."""

    def __init__(self):
        self.mtimes = self.usage = self.usage_mtime = self.totals = self.over = None
        self.conns = {}    # connection id -> [bytes up, bytes down, last active, link id]
        self.pending = {}  # link id -> [up, down] counted but not saved to usage.json yet
        self.seats = {}    # link id -> {ip: since}: the devices that have a place on the link
        self.refused = {}  # link id -> {ip: when}: devices whose connections were closed for the device limit
        self.freed = collections.defaultdict(collections.deque)  # country -> (when, idle connections closed)
        self.peaks = collections.defaultdict(collections.deque)  # country -> (minute, most open)
        self.full_at, self.written, self.last_flush, self.retry_at = {}, None, 0, 0
        self.leases = {}
        self.epochs = {}  # link -> (period, control-plane epoch, local reset generation)
        self.unattributed = [0, 0]  # observed gaps since guard start, never billed

    def reload(self):
        mt = tuple(os.stat(p).st_mtime_ns if os.path.exists(p) else 0 for p in (S_PATH, N_PATH, SUBS_PATH))
        if mt != self.mtimes:
            st = State()
            self.s, self.nodes, self.subs, self.mtimes = st.s, st.nodes, st.subs, mt
            self.api = ClashAPI(self.s)
            self.tags = {("direct" if n.get("direct") else "out-" + n["name"]): n["name"] for n in self.nodes}
        if self.s.get("subscription_origin"):
            self.leases = load(FLEET_SEATS, {})
        mt = os.stat(USAGE_PATH).st_mtime_ns if os.path.exists(USAGE_PATH) else 0
        if self.usage is None or mt != self.usage_mtime:  # changed by the panel, e.g. a usage reset
            self.usage, self.usage_mtime = load_usage(), mt
        self.sync_epochs(self.subs, self.usage)

    def sync_epochs(self, subs, usage):
        # Called again under the writer lock in case a reset landed after the sample.
        epochs = {}
        for sub in subs:
            rec = sub_usage(sub, usage)
            epochs[sub["id"]] = (rec["start"], sub.get("epoch", 0), rec.get("generation"))
        changed = {sid for sid, old in self.epochs.items() if epochs.get(sid) != old}
        for sid in changed:
            self.pending.pop(sid, None)
            if sid not in epochs or epochs[sid][1] != self.epochs[sid][1]:
                self.seats.pop(sid, None)
                self.refused.pop(sid, None)
        if changed:
            for rec in self.conns.values():
                if rec[3] in changed:
                    rec[0] = rec[1] = None  # establish a fresh baseline on the next sample
        self.epochs = epochs

    def used(self, sub):
        # Use the period sampled in reload() even if midnight falls during this tick.
        rec, p = self.usage["subs"][sub["id"]], self.pending.get(sub["id"], (0, 0))
        return rec["up"] + p[0], rec["down"] + p[1]

    def tick(self, now):
        self.reload()
        data = self.api.connections()
        first, seen = self.totals is None, set()
        by_node, by_sub = collections.defaultdict(list), collections.defaultdict(list)
        counted = collections.defaultdict(lambda: [0, 0])  # link id -> bytes since the last look
        for c in data.get("connections") or []:
            cid = c.get("id")
            if not cid:
                continue
            seen.add(cid)
            up, down = int(c.get("upload") or 0), int(c.get("download") or 0)
            m = RULE_USER.search(c.get("rule") or "")
            sid = m.group(1).split(":", 1)[0] if m else None
            if sid and NON_CUSTOMER_SID.match(sid):
                sid = None
            rec = self.conns.get(cid)
            if rec is None:
                # On startup, an open connection's earlier bytes may already be persisted.
                rec = self.conns[cid] = [up, down, now, sid] if first else [0, 0, now, sid]
            if rec[0] is None or sid != rec[3] or up < rec[0] or down < rec[1]:
                rec[:] = [up, down, now, sid]
            if (up, down) != (rec[0], rec[1]):
                if sid in self.epochs:
                    counted[sid][0] += up - rec[0]
                    counted[sid][1] += down - rec[1]
                rec[0], rec[1], rec[2] = up, down, now
            item = (rec[2], cid, (c.get("metadata") or {}).get("sourceIP") or "?")
            node = next((self.tags[t] for t in c.get("chains") or [] if t in self.tags), None)
            if node:
                by_node[node].append(item)
            if sid:
                by_sub[sid].append(item)
        for cid in [k for k in self.conns if k not in seen]:
            del self.conns[cid]
        self.count(data, counted)
        close = {cid for sid, items in by_sub.items() if sid not in self.epochs for _, cid, _ in items}
        nodes_out = self.limit_threads(now, by_node, close)
        subs_out = self.limit_devices(now, by_sub, close)
        over = set()
        for sub in self.subs:
            up, down = self.used(sub)
            rec = self.usage["subs"][sub["id"]]
            subs_out[sub["id"]].update(up=up, down=down, used=up + down, epoch=sub.get("epoch", 0),
                                       start=rec["start"], generation=rec.get("generation"))
            if expired(sub, now) or (sub.get("quota_gb") and up + down + peer_usage(sub) >= sub["quota_gb"] * GIB):
                over.add(sub["id"])  # out of data: close what it still has open
                close.update(cid for _, cid, _ in by_sub.get(sub["id"], []))
        for cid in close:
            try:
                self.api.close(cid)
            except OSError:
                pass
        refresh = (over != self.over and now >= self.retry_at) or now - self.last_flush >= FLUSH_EVERY
        if refresh or self.pending:
            # Persist each active sample. Keep periodic profile rewrites off the hot path.
            self.flush(refresh=refresh)
        return {"time": now, "ok": True, "nodes": nodes_out, "subs": subs_out,
                "unattributed": list(self.unattributed)}

    def count(self, data, counted):
        """Charge only authenticated connection deltas. Never spread short-lived
        connections, probe traffic or other aggregate gaps across customer links."""
        totals = (int(data.get("uploadTotal") or 0), int(data.get("downloadTotal") or 0))
        if self.totals and all(a >= b for a, b in zip(totals, self.totals)):
            for i in (0, 1):
                measured = sum(v[i] for v in counted.values())
                self.unattributed[i] += max(0, totals[i] - self.totals[i] - measured)
        self.totals = totals
        for sid, (up, down) in counted.items():
            p = self.pending.setdefault(sid, [0, 0])
            p[0], p[1] = p[0] + up, p[1] + down

    def limit_threads(self, now, by_node, close):
        out, minute = {}, int(now // 60)
        for n in self.nodes:
            name, items = n["name"], by_node.get(n["name"], [])
            lim, freed = 0 if n.get("direct") else int(n.get("limit") or 0), 0
            if lim and len(items) >= math.ceil(lim * FREE_AT):
                full = len(items) >= lim
                if full:
                    self.full_at[name] = now
                quiet = IDLE_MIN_FULL if full else IDLE_MIN
                for last, cid, _ in sorted(items):  # idle longest first
                    if len(items) - freed <= int(lim * FREE_TO) or now - last < quiet:
                        break
                    close.add(cid)
                    freed += 1
            fq, pk = self.freed[name], self.peaks[name]
            if freed:
                fq.append((now, freed))
            while fq and fq[0][0] < now - 86400:
                fq.popleft()
            open_now = len(items) - freed
            if pk and pk[-1][0] == minute:
                pk[-1] = (minute, max(pk[-1][1], open_now))
            else:
                pk.append((minute, open_now))
            while pk and pk[0][0] <= minute - 60:
                pk.popleft()
            out[name] = {"open": open_now, "limit": lim, "peak": max(c for _, c in pk),
                         "idle": sum(1 for last, cid, _ in items if cid not in close and now - last >= IDLE_MIN),
                         "freed": sum(k for _, k in fq),
                         "full_ago": int(now - self.full_at[name]) if name in self.full_at else None}
        return out

    def limit_devices(self, now, by_sub, close):
        out = {}
        for sub in self.subs:
            sid, lim = sub["id"], int(sub.get("devices") or 0)
            ips = {}  # ip -> [last active, connections]
            for last, _, ip in by_sub.get(sid, []):
                d = ips.setdefault(ip, [0, 0])
                d[0], d[1] = max(d[0], last), d[1] + 1
            seats, refused = self.seats.setdefault(sid, {}), self.refused.setdefault(sid, {})
            for ip in [ip for ip in seats if ip not in ips]:
                del seats[ip]  # that device left, so its place is free
            if expired(sub, now):
                close.update(cid for _, cid, _ in by_sub.get(sid, []))
                seats.clear()
                out[sid] = {"devices": [], "refused": []}
                continue
            if lim:
                remote = set()
                if self.leases.get("until", 0) > now:
                    remote = set(self.leases.get("links", {}).get(sid, []))
                # An address can roam between servers without using a second seat.
                # Reserve the global winners first, then use any remaining seats locally.
                local_limit = max(0, lim - len(remote))
                local = [ip for ip in ips if ip not in remote]
                local.sort(key=lambda ip: (now - ips[ip][0] >= SEAT_IDLE, ip not in seats, -ips[ip][0]))
                winners = remote.union(local[:local_limit])
                for ip in ips:
                    if ip in winners:
                        seats.setdefault(ip, now)
                    else:
                        seats.pop(ip, None)
                        refused[ip] = now
                close.update(cid for _, cid, ip in by_sub.get(sid, []) if ip not in seats)
            else:
                for ip in ips:
                    seats.setdefault(ip, now)
                refused.clear()
            for ip in [ip for ip, t in refused.items() if now - t > 300 or ip in seats]:
                del refused[ip]
            out[sid] = {"devices": [[ip, ips[ip][1], int(now - ips[ip][0])] for ip in seats],
                        "since": [int(seats[ip]) for ip in seats],
                        "refused": [[ip, int(now - t)] for ip, t in refused.items()]}
        return out

    def flush(self, refresh=True):
        """Persist current-period deltas before clearing the retry buffer."""
        with Locked():
            st, usage = State(), load_usage()
            self.sync_epochs(st.subs, usage)
            for sid, (up, down) in self.pending.items():
                rec = usage["subs"][sid]
                rec["up"] += up
                rec["down"] += down
            usage["subs"] = {k: v for k, v in usage["subs"].items() if k in self.epochs}
            save_json(USAGE_PATH, usage)
            self.pending.clear()
            self.usage, self.usage_mtime = usage, os.stat(USAGE_PATH).st_mtime_ns
            if not refresh:
                return
            self.last_flush = time.time()
            info = {x["id"]: st.userinfo(x, usage) for x in st.subs}
            if info != self.written:
                st.write_subs(usage)
                self.written = info
            over = {x["id"] for x in st.subs if expired(x) or over_quota(x, usage)}
            if over != self.over:
                try:
                    msg = st.commit()  # reloads sing-box only if the config really changed
                except Fail as e:
                    print("guard: couldn't update sing-box: %s" % e, file=sys.stderr, flush=True)
                    self.retry_at = time.time() + 30
                    return
                if self.over is not None or msg != "Saved.":
                    print("guard: links out of data: %s. %s" % (", ".join(sorted(over)) or "none", msg), flush=True)
                self.over = over


def guard_status():
    try:
        with open(GUARD_STATUS, encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        return {"ok": False, "error": "Live numbers aren't available: the guard isn't running. On the server, run: vpn restart"}
    if time.time() - st.get("time", 0) > 15:
        return {"ok": False, "error": "Live numbers are out of date: the guard has stopped. On the server, run: vpn restart"}
    return st


# ---------------------------------------------------------------- panel login

def hash_pw(pw, salt=None):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), 200000).hex()
    return "pbkdf2$200000$%s$%s" % (salt, digest)


def check_pw(pw, stored):
    try:
        _, rounds, salt, digest = stored.split("$")
        got = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), int(rounds)).hex()
    except (ValueError, AttributeError):
        return False
    return hmac.compare_digest(got, digest)


def session_key(s):
    # Changing the password changes this key, which logs out every other session.
    return hashlib.sha256((s["panel_secret"] + s.get("panel_hash", "")).encode()).digest()


def make_session(s):
    exp = str(int(time.time()) + 12 * 3600)
    return exp + "." + hmac.new(session_key(s), exp.encode(), "sha256").hexdigest()


def valid_session(s, value):
    exp, _, sig = (value or "").partition(".")
    if not exp.isdigit() or int(exp) < time.time():
        return False
    return hmac.compare_digest(sig, hmac.new(session_key(s), exp.encode(), "sha256").hexdigest())


def cookie(value, age=12 * 3600):
    return "vpn_session=%s; Path=/; Max-Age=%d; HttpOnly; Secure; SameSite=Strict" % (value, age)


# ---------------------------------------------------------------- panel web app

INDEX_HTML = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#c8402a">
<title>ContiNET</title>
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="app.css">
</head>
<body>
<main id="app"><p class="muted">Loading...</p></main>
<script src="app.js"></script>
</body>
</html>
"""

# The ContiNET mark: a globe (ks: lines in the ink colour) crossed by a vermilion link (ps, p).
LOGO_SVG = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" aria-hidden="true">'
            '<circle class="ks" cx="32" cy="32" r="23" stroke-width="4"/>'
            '<ellipse class="ks" cx="32" cy="32" rx="9.5" ry="23" stroke-width="3"/>'
            '<path class="ks" d="M9 32H55" stroke-width="3"/>'
            '<path class="ps" d="M9.5 49.5Q31 59 54.5 14.5" stroke-width="4" stroke-linecap="round"/>'
            '<circle class="p" cx="9.5" cy="49.5" r="5.5"/>'
            '<circle class="p" cx="54.5" cy="14.5" r="5.5"/></svg>')
# The tab icon has fixed colours, plus a light disc so the globe shows on dark tab bars too.
FAVICON_SVG = (LOGO_SVG.replace('aria-hidden="true">', 'aria-hidden="true"><circle cx="32" cy="32" r="25" fill="#f6f4f1"/>', 1)
               .replace('class="ks"', 'fill="none" stroke="#1d2330"').replace('class="ps"', 'fill="none" stroke="#c8402a"')
               .replace('class="p"', 'fill="#c8402a"'))

APP_CSS = """
:root { --bg: #f6f4f1; --card: #fff; --text: #1d2330; --muted: #6b7280; --line: #e6e2dc;
        --brand: #c8402a; --ink: #1d2330; --accent: #c8402a; --accent-text: #fff; --bad: #a3231a; --ok: #1b7f3b;
        --warn: #a85f00; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #121315; --card: #1b1d21; --text: #e9e7e4; --muted: #a09a93; --line: #2c2f35;
          --ink: #e9e7e4; --bad: #ff6b5e; --ok: #4caf50; --warn: #e0a43a; }
}
.logo { display: inline-block; width: 40px; height: 40px; flex: none; }
.logo svg { display: block; width: 100%; height: 100%; }
.logo .ks { fill: none; stroke: var(--ink); } .logo .ps { fill: none; stroke: var(--brand); }
.logo .p { fill: var(--brand); }
.brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
.login .logo { width: 72px; height: 72px; margin: 0 auto 2px; }
.login h1, .login p { text-align: center; margin: 0; }
footer { text-align: center; padding: 4px 0 24px; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--bg); color: var(--text);
       font: 15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
main { max-width: 880px; margin: 0 auto; padding: 16px; }
header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 8px 0 16px; }
header button { white-space: nowrap; flex: none; }
h1 { font-size: 22px; margin: 0; }
h2 { font-size: 17px; margin: 0 0 12px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; margin-bottom: 16px; }
.login { max-width: 360px; margin: 15vh auto; display: grid; gap: 10px; }
.muted { color: var(--muted); font-size: 13px; }
.ok { color: var(--ok); } .bad { color: var(--bad); }
.row { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-top: 1px solid var(--line); flex-wrap: wrap; }
.row:first-of-type { border-top: 0; }
.grow { flex: 1 1 220px; min-width: 0; }
.name { font-weight: 600; }
.btns { display: flex; gap: 6px; flex-wrap: wrap; }
input { font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--line);
        border-radius: 8px; padding: 8px 10px; min-width: 0; }
input[type=checkbox] { padding: 0; accent-color: var(--brand); }
button { font: inherit; border: 1px solid var(--accent); background: var(--accent); color: var(--accent-text);
         border-radius: 8px; padding: 7px 12px; cursor: pointer; }
button.ghost { background: transparent; color: var(--text); border-color: var(--line); }
button.danger { color: var(--bad); }
button:disabled { opacity: .45; cursor: default; }
form.add { display: flex; gap: 8px; flex-wrap: wrap; padding-top: 12px; border-top: 1px solid var(--line); margin-top: 4px; }
form.add input { flex: 1 1 200px; }
form.edit input { flex: 1 1 180px; }
.sub { border-top: 1px solid var(--line); padding: 6px 0 12px; }
.sub:first-of-type { border-top: 0; }
.link { display: flex; gap: 6px; margin: 4px 0 10px; }
.link input { flex: 1; font-family: ui-monospace, Menlo, monospace; font-size: 12px; }
.checks { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-bottom: 8px; }
.checks label { white-space: nowrap; }
.qr { display: block; width: 220px; height: 220px; margin: 0 0 10px; background: #fff; padding: 8px; border-radius: 8px; }
.note { background: color-mix(in srgb, var(--accent) 12%, transparent); border-radius: 8px; padding: 10px 12px; margin-bottom: 16px; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0 0 12px; }
dt { color: var(--muted); } dd { margin: 0; }
.toast { position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); background: var(--text); color: var(--bg);
         padding: 10px 16px; border-radius: 10px; max-width: 90vw; white-space: pre-wrap; z-index: 9; }
.toast.bad { background: var(--bad); color: #fff; }
.meter { margin-top: 6px; max-width: 460px; }
.meter .bar { height: 6px; border-radius: 3px; background: var(--line); overflow: hidden; margin: 3px 0; }
.meter .bar i { display: block; height: 100%; width: 0; background: var(--ok); transition: width .4s; }
.meter.warn .bar i { background: var(--warn); } .meter.full .bar i { background: var(--bad); }
.meter.full .live { color: var(--bad); }
input.small { flex: 0 1 195px !important; }
form.limits { display: flex; flex-wrap: wrap; gap: 8px 10px; align-items: flex-end; margin: 4px 0 12px; padding: 10px 12px;
              border: 1px solid var(--line); border-radius: 8px; }
form.limits label { display: grid; gap: 3px; font-size: 13px; color: var(--muted); }
form.limits input { width: 150px; }
form.limits .hint { flex-basis: 100%; margin: 2px 0 0; }
.devices { margin: 0 0 8px; }
.cardhead { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
.cardhead h2 { margin: 0; }
.cardhead .toggle { margin-left: auto; display: flex; align-items: center; gap: 8px; cursor: pointer; }
button.info { width: 22px; height: 22px; padding: 0; border-radius: 50%; font: italic 600 13px/20px Georgia, serif;
              background: transparent; color: var(--brand); border: 1.5px solid var(--brand); }
.info-box ol { margin: 6px 0 8px; padding-left: 20px; } .info-box li { margin: 3px 0; }
.info-box a { color: var(--brand); }
input.switch { appearance: none; -webkit-appearance: none; width: 40px; height: 22px; border-radius: 11px; padding: 0;
               background: var(--line); position: relative; cursor: pointer; transition: background .2s; border: 0; flex: none; }
input.switch::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%;
                      background: #fff; transition: left .2s; box-shadow: 0 1px 2px rgba(0,0,0,.3); }
input.switch:checked { background: var(--brand); } input.switch:checked::after { left: 21px; }
.nord-places { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 6px 16px; }
.nord-places label { white-space: normal; }
button.linkish { background: none; border: 0; padding: 0; color: var(--brand); text-decoration: underline; font-size: inherit; }
"""

APP_JS = r"""
"use strict";
const LOGO = __LOGO__;
const app = document.getElementById("app");
let state = null, live = null, polling = null;
const GIB = 1024 ** 3;

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
const enc = encodeURIComponent;

function toast(msg, bad) {
  const t = h("div", {class: "toast" + (bad ? " bad" : "")}, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), bad ? 7000 : 3500);
}

async function api(method, path, body) {
  const r = await fetch("api/" + path, {method, credentials: "same-origin",
    headers: {"Content-Type": "application/json", "X-VPN": "1"}, body: body ? JSON.stringify(body) : undefined});
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "login") { showLogin(); throw new Error("Please log in again."); }
  if (!r.ok) throw new Error(d.error || ("Error " + r.status));
  return d;
}

async function act(btn, fn) {
  if (btn) btn.disabled = true;
  try {
    const r = await fn();
    if (r && r.message) toast(r.message);
    if (r && r.state) { state = r.state; render(); }
  } catch (e) { toast(e.message, true); }
  finally { if (btn) btn.disabled = false; }
}

async function load() { state = await api("GET", "state"); render(); startLive(); }

// Live numbers from the guard, every 3 seconds while the page is open and showing the panel.
function startLive() {
  if (polling) return;
  const poll = async () => {
    if (document.hidden || !state || !app.querySelector("header")) return;
    try { live = await api("GET", "live"); } catch (e) { return; }
    paintLive();
  };
  poll();
  polling = setInterval(poll, 3000);
}

function bytes(n) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0; n = Number(n) || 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return i ? n.toFixed(1) + " " + u[i] : n + " B";
}
const day = iso => new Date(iso + "T00:00:00").toLocaleDateString(undefined, {day: "numeric", month: "short"});
const ago = sec => sec < 60 ? "just now" : sec < 3600 ? Math.round(sec / 60) + " min ago" : Math.round(sec / 3600) + " h ago";
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function setBar(el, value, max) {
  const f = max ? Math.min(1, value / max) : 0;
  el.querySelector(".bar i").style.width = (f * 100).toFixed(1) + "%";
  el.classList.toggle("warn", f >= 0.8 && f < 1);
  el.classList.toggle("full", f >= 1);
}

function paintLive() {
  if (!state) return;
  const ok = live && live.ok;
  for (const el of app.querySelectorAll("[data-live-error]")) {
    el.hidden = !live || ok;
    el.textContent = live && !ok ? live.error : "";
  }
  for (const el of app.querySelectorAll("[data-node]")) {
    const n = state.nodes.find(x => x.name === el.dataset.node), x = ok && live.nodes ? live.nodes[el.dataset.node] : null;
    const text = el.querySelector(".live"), bar = el.querySelector(".bar");
    if (!n) continue;
    bar.hidden = !(n.limit && x);
    if (!x) { text.textContent = n.limit ? `Thread limit: ${n.limit}` : ""; continue; }
    const parts = [n.limit ? `${x.open} of ${n.limit} threads in use` : `${plural(x.open, "connection")} open`];
    if (x.open) parts.push(`${x.idle} idle`);
    if (n.limit) parts.push(`peak ${x.peak} in the last hour`);
    if (x.freed) parts.push(`${x.freed} idle closed today`);
    if (x.full_ago != null && x.full_ago < 3600) parts.push(`hit the limit ${ago(x.full_ago)}`);
    if (!n.limit && !n.direct && !n.wg) parts.push("no thread limit set");
    text.textContent = parts.join(" · ");
    if (n.limit) setBar(el, x.open, n.limit);
  }
  for (const sub of state.subs) {
    const x = ok && live.subs ? live.subs[sub.id] : null, used = x ? x.used : sub.usage.used;
    const u = app.querySelector(`[data-sub-usage="${sub.id}"]`), d = app.querySelector(`[data-sub-devices="${sub.id}"]`);
    if (u) {
      const text = u.querySelector(".live");
      u.querySelector(".bar").hidden = !sub.quota_gb;
      if (sub.quota_gb) {
        const total = sub.quota_gb * GIB;
        setBar(u, used, total);
        text.textContent = used >= total
          ? `Out of data: ${bytes(used)} of ${sub.quota_gb} GB used. Its devices can't connect until ${day(sub.usage.reset)}.`
          : `${bytes(used)} of ${sub.quota_gb} GB used · ${bytes(total - used)} left · resets ${day(sub.usage.reset)}`;
      } else {
        u.classList.remove("warn", "full");
        text.textContent = `${bytes(used)} used since ${day(sub.usage.start)} · no data limit`;
      }
    }
    if (d) {
      if (!x) { d.textContent = ""; continue; }
      const n = x.devices.length;
      let t = n ? `${plural(n, "device")} connected now${sub.devices ? ` (limit ${sub.devices})` : ""}: ` +
        x.devices.map(([ip, c, idle]) => `${ip} (${plural(c, "connection")}${idle >= 60 ? ", idle" : ""})`).join(", ")
        : `No devices connected now${sub.devices ? ` (limit ${sub.devices})` : ""}`;
      if (x.refused.length) t += ` · turned away for the device limit: ${x.refused.map(([ip, s]) => `${ip} ${ago(s)}`).join(", ")}`;
      d.textContent = t;
    }
  }
}

function logo() {  // the mark is fixed markup from the server, never user data
  const el = h("span", {class: "logo"});
  el.innerHTML = LOGO;
  return el;
}

function showLogin() {
  const f = h("form", {class: "card login", onsubmit: e => {
      e.preventDefault();
      act(f.querySelector("button"), async () => { await api("POST", "login", {password: f.elements.pw.value}); await load(); });
    }},
    logo(), h("h1", {}, "ContiNET"), h("p", {class: "muted"}, "Log in to manage your VPN"),
    h("input", {type: "password", name: "pw", placeholder: "Password", autocomplete: "current-password", required: true}),
    h("button", {type: "submit"}, "Log in"));
  app.replaceChildren(f);
  f.elements.pw.focus();
}

function render() {
  const s = state.server;
  app.replaceChildren(...[
    h("header", {},
      h("div", {class: "brand"}, logo(),
        h("div", {}, h("h1", {}, "ContiNET"),
          h("div", {class: "muted"}, `${s.flag} ${s.name} · ${s.ip} · `.trim() + " ",
            h("span", {class: s.running ? "ok" : "bad"}, s.running ? "VPN running" : "VPN stopped")))),
      h("button", {class: "ghost", onclick: e => act(e.target, async () => { await api("POST", "logout"); showLogin(); })}, "Log out")),
    s.first_password ? h("div", {class: "note"}, "You're using the password setup made for you. Change it under Settings.") : null,
    nodesCard(), nordCard(), subsCard(), settingsCard(),
    h("footer", {class: "muted"}, `ContiNET ${s.continet} · sing-box ${s.version}`)].filter(Boolean));
  paintLive();
}

function move(btn, i, d) {
  const names = state.nodes.map(n => n.name);
  [names[i], names[i + d]] = [names[i + d], names[i]];
  act(btn, () => api("POST", "nodes-order", {names}));
}

function editNode(row, n) {
  const f = h("form", {class: "row edit", onsubmit: e => {
      e.preventDefault();
      act(f.querySelector("button"), () => api("POST", `nodes/${enc(n.name)}`,
        {name: f.elements.nodename.value.trim(), proxy: n.direct || n.wg ? "" : f.elements.proxy.value.trim(),
         limit: n.direct || n.wg ? undefined : f.elements.limit.value.trim()}));
    }},
    h("input", {name: "nodename", value: n.auto ? "" : n.name, placeholder: `Name (blank: ${n.country || "its country"})`,
      pattern: "[A-Za-z0-9][A-Za-z0-9 \\-]{0,23}", title: "Letters, numbers, spaces or -, up to 24. Blank: named after its country."}),
    n.direct || n.wg ? null : h("input", {name: "proxy", type: "password", autocomplete: "off", placeholder: "New proxy (blank keeps the current one)"}),
    n.direct || n.wg ? null : h("input", {name: "limit", type: "number", min: 0, max: 100000, value: n.limit || "", class: "small",
      placeholder: "Thread limit (blank: none)", title: "The most connections the proxy allows at once (its threads)"}),
    h("button", {type: "submit"}, "Save"),
    h("button", {type: "button", class: "ghost", onclick: render}, "Cancel"));
  row.replaceWith(f);
  f.elements.nodename.focus();
}

function nodesCard() {
  const last = state.nodes.length - 1;
  const rows = state.nodes.map((n, i) => {
    const row = h("div", {class: "row"},
      h("div", {class: "grow"},
        h("div", {class: "name"}, `${n.flag} ${n.name}`.trim()),
        h("div", {class: "muted"}, (n.direct ? "This server's own connection" : n.nord ? `NordVPN proxy · ${n.nord}`
          : n.wg ? "WireGuard" : `SOCKS5 proxy ${n.host}:${n.port}`) +
          (n.auto ? "" : " · custom name")),
        n.exit ? h("div", {class: "muted"}, `Exits at ${n.exit}`) : null,
        h("div", {class: "meter", "data-node": n.name}, h("div", {class: "bar", hidden: true}, h("i")), h("div", {class: "muted live"}))),
      h("div", {class: "btns"},
        h("button", {class: "ghost", title: "Move up", disabled: i === 0, onclick: e => move(e.target, i, -1)}, "↑"),
        h("button", {class: "ghost", title: "Move down", disabled: i === last, onclick: e => move(e.target, i, 1)}, "↓"),
        h("button", {class: "ghost", onclick: e => act(e.target, () => api("POST", `nodes/${enc(n.name)}/test`))}, "Test"),
        h("button", {class: "ghost", onclick: () => editNode(row, n)}, "Edit"),
        n.direct ? null : h("button", {class: "ghost danger", onclick: e => {
          if (confirm(`Delete ${n.name}? It disappears from every link.`)) act(e.target, () => api("DELETE", `nodes/${enc(n.name)}`));
        }}, "Delete")));
    return row;
  });
  const f = h("form", {class: "add", onsubmit: e => {
      e.preventDefault();
      act(f.querySelector("button"), async () => {
        const r = await api("POST", "nodes", {name: f.elements.nodename.value.trim(), proxy: f.elements.proxy.value.trim(),
                                              limit: f.elements.limit.value.trim()});
        f.reset(); return r;
      });
    }},
    h("input", {name: "nodename", placeholder: "Name (blank: its country)", pattern: "[A-Za-z0-9][A-Za-z0-9 \\-]{0,23}",
      title: "Optional. Blank names it after the country it exits in, like USA (USA-1, USA-2 for two)."}),
    h("input", {name: "proxy", type: "password", autocomplete: "off", required: true, placeholder: "host:port:user:pass or user:pass@host:port"}),
    h("input", {name: "limit", type: "number", min: 1, max: 100000, class: "small", placeholder: "Thread limit, e.g. 100",
      title: "The most connections the proxy allows at once (its threads). Optional."}),
    h("button", {type: "submit"}, "Add country"));
  return h("section", {class: "card"}, h("h2", {}, "Countries"),
    h("p", {class: "muted"}, "Every connection an app opens through a proxy uses one of its threads. Near a country's thread limit, ContiNET closes the connections that have sat idle longest, and apps reopen them when they need them."),
    h("p", {class: "muted bad", "data-live-error": "", hidden: true}),
    rows, f);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast("Copied."); }
  catch (e) { window.prompt("Copy this link:", text); }
}

function subCard(sub) {
  const qr = h("img", {class: "qr", alt: "QR code for this link", hidden: true,
    onerror: () => { qr.hidden = true; toast("QR codes need qrencode installed on the server.", true); }});
  const pick = (name, on) => state.nodes.map(x => x.name).filter(x => x === name ? on : sub.nodes.includes(x));
  const lim = h("form", {class: "limits", hidden: true, onsubmit: e => {
      e.preventDefault();
      const el = lim.elements;
      act(lim.querySelector("button"), () => api("POST", `subs/${sub.id}`,
        {devices: el.devices.value.trim(), quota_gb: el.quota.value.trim(), reset_day: el.day.value.trim() || "1"}));
    }},
    h("label", {}, "Devices at once", h("input", {name: "devices", type: "number", min: 0, max: 1000, value: sub.devices || "", placeholder: "No limit"})),
    h("label", {}, "Data per month (GB)", h("input", {name: "quota", type: "number", min: 0, step: "0.01", value: sub.quota_gb || "", placeholder: "No limit"})),
    h("label", {}, "Resets on day", h("input", {name: "day", type: "number", min: 1, max: 28, value: sub.reset_day, required: true})),
    h("button", {type: "submit"}, "Save limits"),
    h("button", {type: "button", class: "ghost", onclick: e => {
      if (confirm(`Set ${sub.name}'s data for this month back to zero?`)) act(e.target, () => api("POST", `subs/${sub.id}/usage-reset`));
    }}, "Reset data used"),
    h("p", {class: "muted hint"}, "A device is one IP address, so devices on the same Wi-Fi count as one. A device keeps its place while it's in use; once it has been quiet for 10 seconds, another can take it. Shadowrocket shows the data used, and the reset day as the expiry date, whenever it updates the subscription."));
  const summary = [`${sub.nodes.length} of ${state.nodes.length} countries`,
    sub.devices ? `${plural(sub.devices, "device")} at once` : "any number of devices",
    sub.quota_gb ? `${sub.quota_gb} GB a month` : "unlimited data"].join(" · ");
  return h("div", {class: "sub"},
    h("div", {class: "row"},
      h("div", {class: "grow"}, h("div", {class: "name"}, sub.name), h("div", {class: "muted"}, summary)),
      h("div", {class: "btns"},
        h("button", {class: "ghost", onclick: () => { lim.hidden = !lim.hidden; }}, "Limits"),
        h("button", {class: "ghost", onclick: e => {
          const name = window.prompt("New name for this link", sub.name);
          if (name && name.trim()) act(e.target, () => api("POST", `subs/${sub.id}`, {name: name.trim()}));
        }}, "Rename"),
        h("button", {class: "ghost", onclick: e => {
          if (confirm(`Make a new link and new keys for "${sub.name}"? Whoever has the old link loses access until they import the new one.`))
            act(e.target, () => api("POST", `subs/${sub.id}/reset`));
        }}, "New link"),
        h("button", {class: "ghost danger", onclick: e => {
          if (confirm(`Delete "${sub.name}"? Whoever uses it loses access.`)) act(e.target, () => api("DELETE", `subs/${sub.id}`));
        }}, "Delete"))),
    h("div", {class: "link"},
      h("input", {readonly: true, value: sub.url, "aria-label": "Subscription link", onfocus: e => e.target.select()}),
      h("button", {onclick: () => copy(sub.url)}, "Copy"),
      h("button", {class: "ghost", onclick: () => { if (!qr.getAttribute("src")) qr.src = `api/subs/${sub.id}/qr`; qr.hidden = !qr.hidden; }}, "QR")),
    qr,
    lim,
    h("div", {class: "meter", "data-sub-usage": sub.id}, h("div", {class: "bar", hidden: true}, h("i")), h("div", {class: "muted live"})),
    h("p", {class: "muted devices", "data-sub-devices": sub.id}),
    h("div", {class: "checks"}, state.nodes.map(n => h("label", {},
      h("input", {type: "checkbox", checked: sub.nodes.includes(n.name),
        onchange: e => act(e.target, () => api("POST", `subs/${sub.id}`, {nodes: pick(n.name, e.target.checked)}))}),
      ` ${n.flag} ${n.name}`))),
    h("label", {class: "muted"},
      h("input", {type: "checkbox", checked: sub.auto, onchange: e => act(e.target, () => api("POST", `subs/${sub.id}`, {auto: e.target.checked}))}),
      " Add new countries to this link automatically"));
}

function subsCard() {
  const f = h("form", {class: "add", onsubmit: e => {
      e.preventDefault();
      act(f.querySelector("button"), async () => {
        const r = await api("POST", "subs", {name: f.elements.subname.value.trim()}); f.reset(); return r;
      });
    }},
    h("input", {name: "subname", placeholder: "New link name, e.g. Family", required: true, maxlength: 40}),
    h("button", {type: "submit"}, "Create link"));
  return h("section", {class: "card"}, h("h2", {}, "Subscription links"),
    h("p", {class: "muted"}, "Each link has its own keys. Untick a country or delete a link, and whoever has that link loses access to it."),
    state.subs.map(subCard), f);
}

let nordEditing = false;

function nordCard() {
  const nord = state.nord;
  const info = h("div", {class: "note info-box", hidden: true},
    h("strong", {}, "How to get your NordVPN service credentials"),
    h("ol", {},
      h("li", {}, "Log in to your Nord Account at ",
        h("a", {href: "https://my.nordaccount.com/", target: "_blank", rel: "noopener noreferrer"}, "my.nordaccount.com"), "."),
      h("li", {}, "Open NordVPN, then Set up NordVPN manually. Nord emails you a code to confirm it's you."),
      h("li", {}, "Under Service credentials, copy the Username and the Password. They're not your Nord email and password."),
      h("li", {}, "Turn on NordVPN proxies here, paste both, and tick the places you want. Each one becomes a country in your links, named after where it exits.")),
    h("p", {class: "muted"}, "Nord's proxies are in the Netherlands, Sweden and the USA. Your phone only ever connects to this server, which connects to Nord, so they work anywhere your links work."));
  const sw = h("input", {type: "checkbox", class: "switch", checked: nord.active, "aria-label": "Activate NordVPN proxies",
    onchange: e => {
      const on = e.target.checked, added = nord.places.filter(p => p.node).map(p => p.node);
      if (!on && added.length && !confirm(`Turn off NordVPN proxies? ${added.join(", ")} disappear from every link.`)) { e.target.checked = true; return; }
      act(e.target, () => api("POST", "nord", {active: on}));
    }});
  const head = h("div", {class: "cardhead"},
    h("h2", {}, "NordVPN proxies"),
    h("button", {class: "info", type: "button", title: "How to get your service credentials", "aria-label": "How to get your service credentials",
      onclick: () => { info.hidden = !info.hidden; }}, "i"),
    h("label", {class: "toggle"}, sw, " Activate NordVPN proxies"));
  const body = [];
  if (nord.active && (!nord.credentials || nordEditing)) {
    const f = h("form", {class: "add", onsubmit: e => {
        e.preventDefault();
        act(f.querySelector("button"), async () => {
          const r = await api("POST", "nord/login", {user: f.elements.user.value.trim(), pass: f.elements.pass.value.trim()});
          nordEditing = false; return r;
        });
      }},
      h("input", {name: "user", autocomplete: "off", required: true, placeholder: "Service credentials: username"}),
      h("input", {name: "pass", type: "password", autocomplete: "off", required: true, placeholder: "Service credentials: password"}),
      h("button", {type: "submit"}, "Save"),
      nordEditing ? h("button", {type: "button", class: "ghost", onclick: () => { nordEditing = false; render(); }}, "Cancel") : null);
    body.push(h("p", {class: "muted"}, "Paste your NordVPN service credentials. Not sure where they are? Press the i."), f);
  } else if (nord.active) {
    body.push(h("div", {class: "checks nord-places"}, nord.places.map(p => h("label", {},
      h("input", {type: "checkbox", checked: !!p.node, onchange: e => act(e.target, () => api("POST", `nord/places/${p.id}`, {on: e.target.checked}))}),
      ` ${p.flag} ${p.label}`, p.node ? h("span", {class: "muted"}, ` · ${p.node}`) : null))),
      h("p", {class: "muted"}, "Ticking a place adds it as a country (it takes a few seconds while it's tested); unticking removes it. New countries go into links that add new countries automatically.",
        " ", h("button", {type: "button", class: "linkish", onclick: () => { nordEditing = true; render(); }}, "Change credentials")));
  } else {
    body.push(h("p", {class: "muted"}, "Use your NordVPN account for extra countries: the Netherlands, Sweden and the USA."));
  }
  return h("section", {class: "card"}, head, info, body);
}

function settingsCard() {
  const s = state.server;
  const f = h("form", {class: "add", onsubmit: e => {
      e.preventDefault();
      const el = f.elements;
      if (el.pw1.value !== el.pw2.value) return toast("The new passwords don't match.", true);
      act(f.querySelector("button"), async () => {
        const r = await api("POST", "password", {current: el.cur.value, new: el.pw1.value}); f.reset(); await load(); return r;
      });
    }},
    h("input", {name: "cur", type: "password", placeholder: "Current password", required: true, autocomplete: "current-password"}),
    h("input", {name: "pw1", type: "password", placeholder: "New password (8+ characters)", required: true, minlength: 8, autocomplete: "new-password"}),
    h("input", {name: "pw2", type: "password", placeholder: "New password again", required: true, minlength: 8, autocomplete: "new-password"}),
    h("button", {type: "submit"}, "Change password"));
  const info = [["Normal link (VLESS-Reality)", `TCP ${s.vless_port}, looks like ${s.sni}`],
                ["HY2 link (Hysteria2)", s.hy2 ? `UDP ${s.hy2_port}` : "off"],
                ["Subscription page", `${s.domain}:${s.sub_port}`], ["sing-box", s.version]];
  return h("section", {class: "card"}, h("h2", {}, "Settings"),
    h("dl", {}, info.map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
    h("p", {class: "muted"}, "To change ports or the site the VPN looks like, edit the settings at the top of setup.sh and run it again. Links and keys are kept."),
    f);
}

api("GET", "me").then(r => r.ok ? load() : showLogin()).catch(() => showLogin());
""".replace("__LOGO__", json.dumps(LOGO_SVG))

FAILS = {}
FAILS_LOCK = threading.Lock()


class Panel(http.server.BaseHTTPRequestHandler):
    server_version, sys_version = "panel", ""

    def log_message(self, fmt, *args):  # no request logs: paths and links are secrets here
        pass

    def send(self, code, body, ctype="application/json; charset=utf-8", headers=()):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False)
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        for k, v in (("Content-Type", ctype), ("Content-Length", str(len(body))), ("Cache-Control", "no-store"),
                     ("X-Content-Type-Options", "nosniff"), ("X-Frame-Options", "DENY"),
                     ("Referrer-Policy", "no-referrer"),
                     ("Content-Security-Policy", "default-src 'self'; img-src 'self'; frame-ancestors 'none'; "
                                                 "base-uri 'none'; form-action 'self'")) + tuple(headers):
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def client_ip(self):  # Caddy sets this; the panel itself only listens on 127.0.0.1
        return (self.headers.get("X-Forwarded-For") or self.client_address[0]).split(",")[0].strip()

    def session(self):
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == "vpn_session":
                return v
        return ""

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 65536:
            raise Fail("That request is too large.")
        if not n:
            return {}
        try:
            data = json.loads(self.rfile.read(n).decode("utf-8"))
        except ValueError:
            raise Fail("Bad request.")
        if not isinstance(data, dict):
            raise Fail("Bad request.")
        return data

    def do_GET(self):
        self.handle_any("GET")

    def do_POST(self):
        self.handle_any("POST")

    def do_DELETE(self):
        self.handle_any("DELETE")

    def handle_any(self, method):
        path = urllib.parse.urlsplit(self.path).path
        try:
            if method == "GET" and path in ("/", "/index.html"):
                return self.send(200, INDEX_HTML, "text/html; charset=utf-8")
            if method == "GET" and path == "/app.js":
                return self.send(200, APP_JS, "text/javascript; charset=utf-8")
            if method == "GET" and path == "/app.css":
                return self.send(200, APP_CSS, "text/css; charset=utf-8")
            if method == "GET" and path == "/favicon.svg":
                return self.send(200, FAVICON_SVG, "image/svg+xml")
            if not path.startswith("/api/"):
                return self.send(404, {"error": "Not found."})
            if method != "GET" and self.headers.get("X-VPN") != "1":  # blocks cross-site form posts
                return self.send(403, {"error": "Forbidden."})
            parts = [urllib.parse.unquote(p) for p in path[len("/api/"):].split("/") if p]
            s = load(S_PATH)
            if parts == ["me"]:
                return self.send(200, {"ok": valid_session(s, self.session())})
            if parts == ["login"] and method == "POST":
                return self.login(s)
            if not valid_session(s, self.session()):
                return self.send(401, {"error": "Please log in."})
            return self.route(method, parts, s)
        except Fail as e:
            return self.send(400, {"error": str(e)})
        except Exception as e:  # keep serving; the details go to the service log
            sys.stderr.write("panel error: %r\n" % (e,))
            sys.stderr.flush()
            return self.send(500, {"error": "Something went wrong on the server. On the server, run: vpn status"})

    def login(self, s):
        ip, now = self.client_ip(), time.time()
        with FAILS_LOCK:
            count, since = FAILS.get(ip, (0, now))
            if now - since > 600:
                count, since = 0, now
        if count >= 5:
            return self.send(429, {"error": "Too many wrong passwords. Wait 10 minutes and try again."})
        if not check_pw(str(self.body().get("password", "")), s.get("panel_hash", "")):
            with FAILS_LOCK:
                FAILS[ip] = (count + 1, since)
            time.sleep(1)
            return self.send(401, {"error": "Wrong password."})
        with FAILS_LOCK:
            FAILS.pop(ip, None)
        return self.send(200, {"ok": True}, headers=[("Set-Cookie", cookie(make_session(s)))])

    def route(self, method, p, s):
        if p == ["logout"] and method == "POST":
            return self.send(200, {"ok": True}, headers=[("Set-Cookie", cookie("", 0))])
        if p == ["state"] and method == "GET":
            return self.send(200, State().public())
        if p == ["live"] and method == "GET":
            return self.send(200, guard_status())
        if len(p) == 3 and p[0] == "subs" and p[2] == "qr" and method == "GET":
            st = State()
            rc, out, _ = run(["qrencode", "-t", "SVG", "-o", "-", st.sub_url(st.sub(p[1]))])
            return self.send(200, out, "image/svg+xml") if rc == 0 else self.send(404, {"error": "No QR."})
        if p == ["password"] and method == "POST":
            b = self.body()
            if not check_pw(str(b.get("current", "")), s.get("panel_hash", "")):
                raise Fail("The current password is wrong.")
            new = str(b.get("new", ""))
            if len(new) < 8:
                raise Fail("Use at least 8 characters.")
            with Locked():
                s = load(S_PATH)
                s["panel_hash"] = hash_pw(new)
                save_json(S_PATH, s)
                if os.path.exists(FIRST_PW):
                    os.unlink(FIRST_PW)
            return self.send(200, {"message": "Password changed."}, headers=[("Set-Cookie", cookie(make_session(s)))])
        b = self.body() if method == "POST" else {}
        with Locked():
            st = State()
            msg = self.change(st, method, p, b)
            return self.send(200, {"message": msg, "state": st.public()})

    @staticmethod
    def change(st, m, p, b):
        if m == "POST" and p == ["nodes"]:
            return st.add_node(str(b.get("name", "")).strip(), parse_proxy(str(b.get("proxy", ""))),
                               parse_count(b.get("limit"), "A thread limit", 100000) or 0)
        if m == "POST" and p == ["nodes-order"]:
            return st.reorder([str(x) for x in b.get("names") or []])
        if len(p) >= 2 and p[0] == "nodes":
            if m == "DELETE" and len(p) == 2:
                return st.remove_node(p[1])
            if m == "POST" and len(p) == 2:
                name = b.get("name")
                return st.edit_node(p[1], None if name is None else str(name), str(b.get("proxy") or ""), b.get("limit"))
            if m == "POST" and p[2:] == ["test"]:
                return st.test_node(p[1])
        if m == "POST" and p == ["nord"]:
            return st.nord_activate(bool(b.get("active")))
        if m == "POST" and p == ["nord", "login"]:
            return st.nord_login(str(b.get("user", "")), str(b.get("pass", "")))
        if m == "POST" and len(p) == 3 and p[:2] == ["nord", "places"]:
            return st.nord_place(p[2], bool(b.get("on")))
        if m == "POST" and p == ["subs"]:
            return st.add_sub(str(b.get("name", "")))
        if len(p) >= 2 and p[0] == "subs":
            if m == "DELETE" and len(p) == 2:
                return st.remove_sub(p[1])
            if m == "POST" and len(p) == 2:
                return st.edit_sub(p[1], b)
            if m == "POST" and p[2:] == ["reset"]:
                return st.reset_sub(p[1])
            if m == "POST" and p[2:] == ["usage-reset"]:
                return st.reset_usage(p[1])
        raise Fail("Unknown action.")


class PanelServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


# ---------------------------------------------------------------- commands

USAGE = """ContiNET: manage this VPN server.

vpn list                 show your countries and subscription links
vpn add [NAME]           add a SOCKS5 proxy (asks for it); named after its country unless you give a NAME
vpn wg add FILE [NAME]   test and add a single-peer WireGuard exit (use - for piped input)
vpn wg replace NAME FILE test and replace an exit, keeping subscription keys
vpn wg list              show WireGuard exits
vpn wg remove NAME       remove a WireGuard exit from every link
vpn rename NAME NEW      give a country its own name; vpn rename NAME auto names it after its country again
vpn change NAME          put a new proxy behind a country; its links stay the same
vpn remove NAME          delete a country
vpn sub [LINK]           show subscription links and QR codes (import one, then just refresh)
vpn links NAME [LINK]    show one country's single links and QR codes
vpn test                 check each country's exit IP (and update its flag)
vpn usage                live: threads per country, devices and data per link
vpn limit NAME [N|off]   most connections a country's proxy allows at once (its threads)
vpn devices LINK [N|off] most devices that can use a link at once
vpn quota LINK [GB|off] [DAY]   data per month for a link, resetting on DAY (1-28)
vpn quota LINK reset     set a link's data for this month back to zero
vpn nord                 show NordVPN's proxy places and which are added
vpn nord login           save your NordVPN service credentials (Nord Account: NordVPN, Set up manually)
vpn nord add PLACE       add a NordVPN place, e.g. vpn nord add amsterdam (vpn nord remove PLACE takes it out)
vpn panel                show the web panel address and login
vpn panel password       set a new panel password
vpn status               show whether everything is running
vpn restart              rebuild the config and restart the VPN
vpn update               update sing-box and, if present, Caddy
vpn backup [FILE]        save local server state to a private archive
vpn restore FILE         restore local state (managed agents keep their identity)
vpn uninstall            remove the VPN from this server"""


def qr(text):
    if shutil.which("qrencode"):
        subprocess.run(["qrencode", "-t", "ANSIUTF8", text])


def read_proxy(name):
    """Ask for a proxy (hidden when typed), check it, and return the text as given."""
    if sys.stdin.isatty():
        text = getpass.getpass("Proxy for %s as host:port:user:pass or user:pass@host:port (hidden): " % name)
    else:
        text = sys.stdin.readline()
    parse_proxy(text)
    return text.strip()


def sub_limits(sub):
    return "%s, %s" % ("%d devices at once" % sub["devices"] if sub.get("devices") else "any number of devices",
                       "%g GB a month (resets on day %d)" % (sub["quota_gb"], sub.get("reset_day", 1))
                       if sub.get("quota_gb") else "unlimited data")


def cmd_list():
    st = State()
    for n in st.nodes:
        where = ("this server itself" if n.get("direct") else "WireGuard" if n.get("wg") else
                 "proxy " + hostport(n["host"], n["port"]))
        if n.get("limit"):
            where += ", at most %d threads" % n["limit"]
        print("%-24s %s" % (st.label(n), where))
    print()
    for sub in st.subs:
        print("Link %s: %s (%s)" % (sub["name"], ", ".join(sub["nodes"]) or "no countries", sub_limits(sub)))


def cmd_limit(name, value=None):
    n = State().node(name)
    if value is None:
        print("%s: %s" % (name, "at most %d threads at once" % n["limit"] if n.get("limit") else "no thread limit"))
        return
    with Locked():
        print(State().edit_node(name, name, "", value))


def cmd_devices(key, value=None):
    sub = State().sub(key)
    if value is None:
        print("%s: %s" % (sub["name"], sub_limits(sub)))
        return
    with Locked():
        print(State().edit_sub(key, {"devices": value}))


def cmd_quota(key, value=None, day=None):
    sub = State().sub(key)
    if value is None:
        print("%s: %s" % (sub["name"], sub_limits(sub)))
        return
    with Locked():
        st = State()
        if value == "reset" and day is None:
            print(st.reset_usage(key))
            return
        changes = {"quota_gb": value}
        if day is not None:
            changes["reset_day"] = day
        print(st.edit_sub(key, changes))


def cmd_usage():
    st, live, usage = State(), guard_status(), load_usage()
    if not live.get("ok"):
        print(live.get("error"))
    print("Countries:")
    for n in st.nodes:
        x = (live.get("nodes") or {}).get(n["name"])
        lim = n.get("limit")
        now = ("%d of %d threads in use" % (x["open"], lim) if lim else "%d connections open" % x["open"]) if x else "?"
        extra = ", %d idle, peak %d in the last hour, %d idle closed today" % (x["idle"], x["peak"], x["freed"]) if x else ""
        print("  %-14s %s%s" % (n["name"], now, extra))
    print("Links:")
    for sub in st.subs:
        x = (live.get("subs") or {}).get(sub["id"])
        rec = sub_usage(sub, usage)
        used = x["used"] if x else rec["up"] + rec["down"]
        start = datetime.datetime.strptime(rec["start"], "%Y-%m-%d").date()
        data = ("%s of %g GB used, resets %s" % (fmt_bytes(used), sub["quota_gb"], utc_day(sub["term_end"]) if sub.get("term_end") else next_reset(start))
                if sub.get("quota_gb") else "%s used since %s" % (fmt_bytes(used), rec["start"]))
        if sub.get("quota_gb") and used >= sub["quota_gb"] * GIB:
            data += " (OUT OF DATA: its devices can't connect)"
        devs = ", ".join("%s (%d connection%s)" % (ip, c, "" if c == 1 else "s") for ip, c, _ in x["devices"]) if x else "?"
        print("  %s: %s" % (sub["name"], data))
        print("    devices now%s: %s" % (" (limit %d)" % sub["devices"] if sub.get("devices") else "", devs or "none"))
        if x and x["refused"]:
            print("    turned away for the device limit: %s" % ", ".join("%s %ds ago" % (ip, t) for ip, t in x["refused"]))


def cmd_add(name=None):
    if name:
        State().check_name(name)
    proxy = parse_proxy(read_proxy(name or "the new country"))
    with Locked():
        print(State().add_node(name or "", proxy))


def read_wg(path):
    try:
        if path == "-":
            if sys.stdin.isatty():
                raise Fail("Pipe a WireGuard config to stdin or supply a file path.")
            text = sys.stdin.read(WG_MAX_CONFIG + 1)
        else:
            with open(path, encoding="utf-8-sig") as f:
                text = f.read(WG_MAX_CONFIG + 1)
    except (OSError, UnicodeError):
        raise Fail("Could not read the WireGuard config as UTF-8.") from None
    return parse_wg(text)


def cmd_wg(args):
    st = State()
    if not args or args == ["list"]:
        print("\n".join(st.label(n) + " (WireGuard)" for n in st.wg_nodes()) or "No WireGuard exits.")
        return
    if args[0] == "remove" and len(args) == 2:
        with Locked():
            st = State()
            if not st.node(args[1]).get("wg"):
                raise Fail("Select a WireGuard exit.")
            return print(st.remove_node(args[1]))
    if args[0] == "add" and len(args) in (2, 3):
        name, path = args[2].strip() if len(args) == 3 else "", args[1]
        if name:
            st.check_name(name)
    elif args[0] == "replace" and len(args) == 3:
        name, path = args[1:]
        if not st.node(name).get("wg"):
            raise Fail("Select a WireGuard exit.")
    else:
        raise Fail("Use vpn wg add FILE [NAME], replace NAME FILE, list or remove NAME.")
    wg = read_wg(path)
    try:
        info = wg_trial(wg)  # no mutation lock while waiting for the provider
        with Locked():
            st = State()
            print((st.add_wg if args[0] == "add" else st.replace_wg)(name, wg, info))
    except (OSError, subprocess.TimeoutExpired):
        raise Fail("WireGuard setup failed. Check the local service and try again.") from None


def cmd_nord(args):
    sub = args[0] if args else ""
    if not args:
        st = State()
        pub = st.nord_public()
        print("NordVPN proxies: %s, credentials %s" % ("on" if pub["active"] else "off", "saved" if pub["credentials"] else "not saved"))
        for x in pub["places"]:
            print("  %-12s %-28s %s" % (x["id"], x["label"], ("added as " + x["node"]) if x["node"] else ""))
        return
    if sub == "login" and len(args) == 1:
        if sys.stdin.isatty():
            user = input("Service credentials username: ")
            pw = getpass.getpass("Service credentials password (hidden): ")
        else:
            user, pw = sys.stdin.readline(), sys.stdin.readline()
        with Locked():
            print(State().nord_login(user, pw))
    elif sub in ("add", "remove") and len(args) == 2:
        with Locked():
            print(State().nord_place(args[1], sub == "add"))
    elif sub == "off" and len(args) == 1:
        with Locked():
            print(State().nord_activate(False))
    else:
        print(USAGE)


def cmd_setup_nord(places=""):
    """Used by setup.sh: username and password on stdin (both may be blank), then a comma list of places."""
    user, pw = sys.stdin.readline().strip(), sys.stdin.readline().strip()
    if user and pw:
        with Locked():
            print(State().nord_login(user, pw))
    for place in [x.strip().lower().replace(" ", "-") for x in (places or "").split(",") if x.strip()]:
        with Locked():
            print(State().nord_place(place, True))


def cmd_rename(name, new):
    with Locked():
        print(State().edit_node(name, "" if new.lower() == "auto" else new))


def cmd_setup_proxy(limit=None):
    """Used by setup.sh: one PROXIES line on stdin, "proxy" or "Name=proxy". Updates the country with that
    name or that proxy address if there is one, otherwise adds it."""
    line = sys.stdin.readline().strip()
    head, eq, rest = line.partition("=")
    name, spec = (head.strip(), rest.strip()) if eq and NAME_RE.match(head.strip()) else ("", line)
    proxy = parse_proxy(spec)
    with Locked():
        st = State()
        n = (next((x for x in st.nodes if name and x["name"] == name), None) or
             next((x for x in st.nodes if not x.get("direct") and x.get("host") == proxy["host"]
                   and x.get("port") == proxy["port"]), None))
        if n:
            print(st.edit_node(n["name"], name or None, spec, limit or None))
        else:
            print(st.add_node(name, proxy, parse_count(limit or None, "PROXY_LIMIT", 100000) or 0))


def cmd_change(name):
    node = State().node(name)
    if node.get("direct"):
        raise Fail("%s is this server itself and has no proxy." % name)
    if node.get("wg"):
        raise Fail("Use vpn wg replace NAME FILE.")
    text = read_proxy(name)
    with Locked():
        print(State().edit_node(name, None, text))


def cmd_remove(name, yes=False):
    State().node(name)
    if not yes and input("Remove %s from every link? [y/N] " % name).strip().lower() != "y":
        print("Nothing changed.")
        return
    with Locked():
        print(State().remove_node(name))


def cmd_sub(key=None):
    st = State()
    with Locked():
        st.write_subs()
    for sub in [st.sub(key)] if key else st.subs:
        url = st.sub_url(sub)
        print("\n%s (%s):\n%s" % (sub["name"], ", ".join(sub["nodes"]) or "no countries", url))
        qr(url)
    if not st.subs:
        print("There are no subscription links. Make one in the panel.")
        return
    code = run(["curl", "-s", "--max-time", "10", "-o", "/dev/null", "-w", "%{http_code}", st.sub_url(st.subs[0])])[1]
    if code == "200":
        print("The links work.")
    else:
        print("The links aren't answering yet. Check that TCP %s and %s are open in your provider's firewall, "
              "then run: vpn restart" % (st.s.get("sub_port", 8443), st.s.get("sub_http_port", 80)))


def cmd_links(name, key=None):
    st = State()
    st.node(name)
    sub = st.sub(key) if key else next((x for x in st.subs if name in x["nodes"]), None)
    if not sub or name not in sub["nodes"]:
        raise Fail("%s isn't in %s." % (name, "that link" if key else "any link"))
    print("Keys from the link %s:" % sub["name"])
    for link in st.links(sub, name):
        print("\n%s:\n%s" % (urllib.parse.unquote(link.rsplit("#", 1)[1]), link))
        qr(link)


def cmd_test():
    with Locked():
        st = State()
        for n in st.nodes:
            info = exit_info(via(st.s, n), 10 if n.get("direct") else 15)
            if info:
                n["cc"], n["exit"] = info.get("country", ""), fmt_exit(info)
                print("%s exit: %s" % (n["name"], n["exit"]))
            elif n.get("wg"):
                print("%s exit: no answer through WireGuard." % n["name"])
            else:
                print("%s exit: no answer. Check its proxy, or swap it with: vpn change %s" % (n["name"], n["name"]))
        st.commit()
        if st.renamed:
            print("Names follow the exits:%s" % st.said_renames())
    print("Flags and names match these exits. If one changed, refresh the subscription in your app.")


def cmd_panel(args):
    st = State()
    if os.path.exists(AGENT_PATH):
        print("Managed by %s" % load(AGENT_PATH)["origin"])
        return
    if not st.s.get("panel", True):
        raise Fail("The panel is turned off. Set PANEL=yes in setup.sh and run it again.")
    if args[:1] == ["password"]:
        pw = getpass.getpass("New panel password (8+ characters, blank makes one up): ")
        if pw and pw != getpass.getpass("Again: "):
            raise Fail("They don't match. Nothing changed.")
        if pw and len(pw) < 8:
            raise Fail("Use at least 8 characters. Nothing changed.")
        made = not pw
        pw = pw or secrets.token_urlsafe(12)
        with Locked():
            st = State()
            st.s["panel_hash"] = hash_pw(pw)
            save_json(S_PATH, st.s)
            if os.path.exists(FIRST_PW):
                os.unlink(FIRST_PW)
        print("Panel password changed." + (" It is: %s" % pw if made else ""))
        return
    print("ContiNET panel: %s" % st.panel_url())
    try:
        with open(FIRST_PW) as f:
            print("Password:  %s   (change it in the panel)" % f.read().strip())
    except FileNotFoundError:
        print("Password:  the one you set. Forgot it? Run: vpn panel password")


def cmd_status():
    st = State()
    names = [SVC_SB, SVC_GUARD]
    if not st.s.get("agent_only"):
        names.append(SVC_CADDY)
    if os.path.exists(AGENT_PATH):
        names.append("vpn-agent")
    elif st.s.get("panel", True):
        names.append(SVC_PANEL)
    for name in names:
        print("%-14s %s" % (name, "running" if svc("active", name) else "STOPPED"))
    print("sing-box %s" % sb_version())
    if SVC_CADDY in names:
        print(run([CADDY, "version"])[1].split(" ")[0].strip() or "Caddy ?")
    print("Countries: %s" % ", ".join(n["name"] for n in st.nodes))
    print("Links: %s" % ", ".join(x["name"] for x in st.subs))
    if SVC_PANEL in names:
        print("Panel: %s" % st.panel_url())


def make_backup():
    """Return a gzip tar of allowlisted local state. Never includes agent credentials or generated config."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as archive:
        managed_id = load(AGENT_PATH, {}).get("id") if os.path.exists(AGENT_PATH) else None
        about = {"made_by": "ContiNET %s" % VERSION, "made": time.strftime("%Y-%m-%d %H:%M:%S %z"),
                 "managed_server_id": managed_id}
        for name in ("backup.json",) + BACKUP_FILES:
            if name == "backup.json":
                data = (json.dumps(about, indent=2) + "\n").encode("utf-8")
            else:
                try:
                    with open(backup_paths()[name], "rb") as f:
                        data = f.read(BACKUP_MAX_FILE + 1)
                except FileNotFoundError:
                    continue
                if len(data) > BACKUP_MAX_FILE:
                    raise Fail("/etc/vpn/%s is too large to back up." % name)
            info = tarfile.TarInfo(name)
            info.size, info.mtime, info.mode = len(data), int(time.time()), 0o600
            archive.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def read_backup(path):
    """Validate a backup's members and required JSON before returning its local files."""
    try:
        archive = tarfile.open(path, "r:gz")
    except (OSError, tarfile.TarError):
        raise Fail("%s isn't a ContiNET backup (a .tgz from vpn backup)." % path)
    files = {}
    with archive:
        for member in archive.getmembers():
            if (member.name not in ("backup.json",) + BACKUP_FILES or not member.isfile()
                    or member.size > BACKUP_MAX_FILE or member.name in files):
                raise Fail("%s isn't a ContiNET backup: it has an invalid member %s." % (path, member.name))
            stream = archive.extractfile(member)
            data = stream.read(BACKUP_MAX_FILE + 1) if stream else b""
            if len(data) != member.size or len(data) > BACKUP_MAX_FILE:
                raise Fail("%s has an invalid or oversized member %s." % (path, member.name))
            files[member.name] = data
    try:
        about = json.loads(files["backup.json"].decode("utf-8"))
        server, nodes, subs = (json.loads(files[k].decode("utf-8")) for k in ("server.json", "nodes.json", "subs.json"))
        if "usage.json" in files and not isinstance(json.loads(files["usage.json"].decode("utf-8")), dict):
            raise ValueError("invalid usage")
        for name in ("cert.pem", "key.pem", ".panel-first-password"):
            if name in files:
                files[name].decode("utf-8")
    except (KeyError, UnicodeDecodeError, ValueError):
        raise Fail("%s is missing its settings, countries or links, or contains invalid state." % path)
    if not (isinstance(about, dict) and isinstance(server, dict) and server.get("priv") and server.get("pub") and
            isinstance(nodes, list) and isinstance(subs, list) and
            all(isinstance(node, dict) for node in nodes) and all(isinstance(sub, dict) for sub in subs) and
            any(node.get("direct") for node in nodes)):
        raise Fail("%s doesn't look like a complete ContiNET backup." % path)
    return files, server


def cmd_backup(path=None):
    path = path or "/root/continet-backup-%s.tgz" % time.strftime("%Y-%m-%d")
    with Locked():
        data = make_backup()
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(data)
    except BaseException:
        try:
            os.close(fd)
        except OSError:
            pass
        raise
    print("Saved %s. It contains VPN keys and credentials; keep it private." % path)


def cmd_restore(path, yes=False):
    if not os.path.exists(SB):
        raise Fail("Set this server up first (sh setup.sh), then run: vpn restore %s" % path)
    files, server = read_backup(path)
    about = json.loads(files["backup.json"].decode("utf-8"))
    source_id = about.get("managed_server_id")
    dest_id = load(AGENT_PATH, {}).get("id") if os.path.exists(AGENT_PATH) else None
    if source_id != dest_id:
        raise Fail("This backup belongs to a different managed server identity. Re-key or enroll the intended server through the control plane before restoring.")
    if not yes:
        try:
            answer = input("Replace this server's VPN settings, countries, links and keys with %s? [y/N] " % path)
        except EOFError:
            answer = ""
        if answer.strip().lower() != "y":
            print("Nothing changed.")
            return
    with Locked():
        if os.path.exists(S_PATH):
            safe = "/root/vpn-before-restore-%s.tgz" % time.strftime("%Y%m%d-%H%M%S")
            fd = os.open(safe, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(make_backup())
            print("Saved the current server state first: %s" % safe)
        # Prefer the destination's current public address, keeping a custom domain intact.
        old_ip = server.get("ip", "")
        rc, out, _ = run(["curl", "-s", "--max-time", "10", "https://ipinfo.io/json"])
        try:
            current_ip = json.loads(out).get("ip") if rc == 0 else None
        except (ValueError, AttributeError):
            current_ip = None
        current_ip = os.environ.get("PUBLIC_IP") or current_ip
        for family in ("-4", "-6"):
            if not current_ip:
                candidate = run(["curl", family, "-s", "--max-time", "10", "https://api64.ipify.org"])[1].strip()
                if candidate:
                    current_ip = candidate
        if current_ip:
            server["ip"] = current_ip
            if server.get("subdomain") == re.sub(r"[.:]", "-", old_ip) + ".sslip.io":
                server["subdomain"] = re.sub(r"[.:]", "-", current_ip) + ".sslip.io"
            files["server.json"] = (json.dumps(server, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
        for name in BACKUP_FILES:
            target = backup_paths()[name]
            if name in files:
                write_file(target, files[name].decode("utf-8"))
            elif os.path.exists(target):
                os.unlink(target)
    # Rebuild derived sing-box and standalone Caddy configuration from the restored settings.
    State().commit()
    if not dest_id:
        settings = load(S_PATH)
        panel = CADDY_PANEL.format(token=settings["panel_token"], port=settings["panel_port"]) if settings.get("panel") else ""
        write_file(CADDYFILE, CADDY_TEMPLATE.format(http=settings["sub_http_port"], sub=settings["sub_port"],
                                                     domain=settings["subdomain"], panel=panel, web=WEB),
                   0o640, ("root", WEB_USER))
    cmd_restart()
    print("Restored %s. Managed agent identity was left unchanged." % path)


def cmd_restart():
    state = State().s
    managed = os.path.exists(AGENT_PATH)
    services = [(SVC_GUARD, True)]
    if not state.get("agent_only"):
        services += [(SVC_CADDY, True), (SVC_PANEL, not managed and state.get("panel", True))]
    if managed:
        services.append(("vpn-agent", True))
    for name, on in services:
        if on:
            svc("enable", name)
            svc("restart", name)
        else:
            svc("stop", name)
            svc("disable", name)
    time.sleep(2)
    for name, on in services:
        if on and not svc("active", name):
            raise Fail("%s did not start:\n%s" % (name, svc_logs(name)))
    with Locked():
        print(State().commit(restart=True))


ARCH = {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64", "arm64": "arm64", "armv7l": "armv7",
        "armv6l": "armv6", "ppc64le": "ppc64le", "riscv64": "riscv64", "s390x": "s390x"}


def latest(repo):
    rc, out, err = run(["curl", "-fsSL", "--max-time", "20", "https://api.github.com/repos/%s/releases/latest" % repo])
    try:
        return json.loads(out)["tag_name"].lstrip("v")
    except (ValueError, KeyError):
        raise Fail("Couldn't ask GitHub for the latest %s (%s)." % (repo, (err or out).strip()[:200]))


def download(url, dest):
    rc, _, err = run(["curl", "-fsSL", "--retry", "2", "--max-time", "300", "-o", dest, url], timeout=320)
    if rc != 0:
        raise Fail("Download failed: %s (%s)" % (url, err.strip()))


def put_binary(data, dest):
    tmp = dest + ".new"
    with open(tmp, "wb") as f:
        f.write(data)
    os.chmod(tmp, 0o755)
    os.replace(tmp, dest)  # a rename works even while the old one is running


def cmd_update():
    arch = ARCH.get(os.uname().machine)
    if not arch:
        raise Fail("This CPU type (%s) isn't supported." % os.uname().machine)
    want_sb = os.environ.get("SINGBOX_VERSION") or latest("SagerNet/sing-box")
    agent_only = bool(os.environ.get("CONTINET_CONTROL")) or load(S_PATH, {}).get("agent_only")
    want_caddy = "" if agent_only else os.environ.get("CADDY_VERSION") or latest("caddyserver/caddy")
    have_caddy = "" if agent_only else run([CADDY, "version"])[1].split(" ")[0].strip().lstrip("v")
    changed = []
    with tempfile.TemporaryDirectory() as tmp:
        if (sb_version() if os.path.exists(SB) else "") != want_sb:
            print("Downloading sing-box %s" % want_sb)
            name = "sing-box-%s-linux-%s" % (want_sb, arch)
            download("https://github.com/SagerNet/sing-box/releases/download/v%s/%s.tar.gz" % (want_sb, name),
                     tmp + "/sb.tgz")
            with tarfile.open(tmp + "/sb.tgz") as t:
                put_binary(t.extractfile(name + "/sing-box").read(), SB)
            changed.append(SVC_SB)
        if have_caddy != want_caddy:
            print("Downloading Caddy %s" % want_caddy)
            base = "https://github.com/caddyserver/caddy/releases/download/v%s/caddy_%s_" % (want_caddy, want_caddy)
            fname = "caddy_%s_linux_%s.tar.gz" % (want_caddy, arch)
            download(base + "linux_%s.tar.gz" % arch, tmp + "/caddy.tgz")
            download(base + "checksums.txt", tmp + "/sums")
            with open(tmp + "/sums") as f:
                want = next((l.split()[0] for l in f if l.split()[1:] == [fname]), None)
            with open(tmp + "/caddy.tgz", "rb") as f:
                got = hashlib.sha512(f.read()).hexdigest()
            if want != got:
                raise Fail("The Caddy download didn't match its checksum. Nothing changed.")
            with tarfile.open(tmp + "/caddy.tgz") as t:
                put_binary(t.extractfile("caddy").read(), CADDY)
            changed.append(SVC_CADDY)
    for name in changed:
        if svc("active", name):
            svc("restart", name)
    if agent_only:
        print("sing-box %s is installed." % want_sb)
        return
    print("sing-box %s and Caddy %s are installed." % (want_sb, want_caddy) if changed else
          "sing-box %s and Caddy %s are already the latest." % (want_sb, want_caddy))


CADDY_TEMPLATE = """{{
    admin off
    persist_config off
    http_port {http}
    https_port {sub}
}}

{domain}:{sub} {{
    header -Server
{panel}    handle {{
        root * {web}
        header Cache-Control "no-store"
        header Content-Type "text/plain; charset=utf-8"
        templates
        file_server
    }}
}}
"""

CADDY_PANEL = """    redir /{token} /{token}/
    handle_path /{token}/* {{
        reverse_proxy 127.0.0.1:{port}
    }}
"""


def cmd_init():
    """Called by setup.sh: create or update /etc/vpn from the settings it passes in."""
    env = os.environ.get
    rc, out, _ = run(["curl", "-s", "--max-time", "10", "https://ipinfo.io/json"])
    try:
        here = json.loads(out) if rc == 0 else {}
    except ValueError:
        here = {}
    s, nodes = load(S_PATH, {}), load(N_PATH, [])
    ip = env("PUBLIC_IP") or here.get("ip")
    for flagged in ("-4", "-6"):
        if not ip:
            ip = run(["curl", flagged, "-s", "--max-time", "10", "https://api64.ipify.org"])[1].strip()
    ip = ip or s.get("ip")
    if not ip:
        raise Fail("Couldn't find this server's public IP. Set PUBLIC_IP at the top of setup.sh.")
    if not s.get("priv"):
        rc, out, err = run([SB, "generate", "reality-keypair"])
        keys = dict(line.split(": ", 1) for line in out.splitlines() if ": " in line)
        if "PrivateKey" not in keys or "PublicKey" not in keys:
            raise Fail("sing-box couldn't make the server keys: %s" % (err or out or "no output").strip())
        s["priv"], s["pub"] = keys["PrivateKey"].strip(), keys["PublicKey"].strip()
        s["sid"] = run([SB, "generate", "rand", "--hex", "8"])[1].strip()
    s.setdefault("subtok", secrets.token_hex(16))
    direct = next((n for n in nodes if n.get("direct")), None)
    custom = clean_name(env("SERVER_NAME", ""))  # blank: named after the country the server is in
    if custom and any(n["name"] == custom and n is not direct for n in nodes):
        raise Fail("A country is already called %s. Pick another SERVER_NAME." % custom)
    ports = {k: int(env(k.upper(), d)) for k, d in
             (("vless_port", "443"), ("hy2_port", "443"), ("sub_port", "8443"), ("sub_http_port", "80"),
              ("panel_port", "8099"), ("api_port", "8098"))}
    s.update(ports, ip=ip, sni=env("REALITY_SNI", "www.microsoft.com"), hy2_sni=env("HY2_SNI", "bing.com"),
             hy2=env("HY2", "yes") == "yes", panel=env("PANEL", "yes") == "yes",
             subdomain=env("SUB_DOMAIN") or re.sub(r"[.:]", "-", ip) + ".sslip.io")
    s.setdefault("panel_token", secrets.token_hex(12))
    s.setdefault("panel_secret", secrets.token_hex(32))
    s.setdefault("api_secret", secrets.token_hex(24))
    if env("CONTINET_CONTROL"):
        s["panel"] = False
    elif env("PANEL_PASSWORD"):
        s["panel_hash"] = hash_pw(env("PANEL_PASSWORD"))
        if os.path.exists(FIRST_PW):
            os.unlink(FIRST_PW)
    elif not s.get("panel_hash"):
        pw = secrets.token_urlsafe(12)
        s["panel_hash"] = hash_pw(pw)
        write_file(FIRST_PW, pw + "\n")
    if not direct:
        direct = {"name": "Server", "direct": True}
        nodes.insert(0, direct)
    for n in nodes:  # names from older versions now follow their countries too
        n.setdefault("auto", True)
    nord_hand = next((n for n in nodes if n.get("host") in NORD_BY_HOST), None)
    if nord_hand and not (s.get("nord") or {}).get("user"):  # Nord proxies added by hand: keep their login
        s["nord"] = {"user": nord_hand["user"], "pass": nord_hand["pass"], "active": True}
    direct["cc"] = here.get("country") or direct.get("cc", "")
    direct["auto"] = not custom
    old = direct["name"]  # renamed below through State, so the links follow
    save_json(S_PATH, s)
    save_json(N_PATH, nodes)
    if not (os.path.exists(CERT) and os.path.exists(KEY)):
        rc, _, err = run(["openssl", "req", "-x509", "-nodes", "-newkey", "ec", "-pkeyopt",
                          "ec_paramgen_curve:prime256v1", "-days", "3650", "-keyout", KEY, "-out", CERT,
                          "-subj", "/CN=" + s["hy2_sni"]])
        if rc != 0:
            raise Fail("Couldn't make the Hysteria2 certificate: " + err.strip())
    for path in (CERT, KEY):
        os.chown(path, *ids(USER))
        os.chmod(path, 0o600)
    st = State()
    if env("CONTINET_CONTROL") and not os.path.exists(SUBS_PATH):
        st.s["agent_only"] = True
        st.subs = []
    if custom and old != custom:
        st.rename(old, custom)
    st.auto_names()
    name = st.s["name"] = st.direct()["name"]
    st.save()
    if st.s.get("agent_only"):
        return
    panel = CADDY_PANEL.format(token=s["panel_token"], port=s["panel_port"]) if s["panel"] else ""
    write_file(CADDYFILE, CADDY_TEMPLATE.format(http=s["sub_http_port"], sub=s["sub_port"], domain=s["subdomain"],
                                                panel=panel, web=WEB), 0o640, ("root", WEB_USER))
    print("Server: %s %s at %s" % (flag(direct["cc"]), name, ip))


def cmd_serve():
    s = load(S_PATH)
    if os.geteuid() == 0:
        print("Note: the panel normally runs as the vpn user, not root.", file=sys.stderr)
    httpd = PanelServer(("127.0.0.1", int(s.get("panel_port", 8099))), Panel)
    print("Panel listening on 127.0.0.1:%s" % s.get("panel_port", 8099), flush=True)
    httpd.serve_forever()


AGENT_PATH = D + "/agent.json"

class Health:
    """The last few health samples per node, in memory only: when the node was probed, whether the
    probe got through, and how many milliseconds it took. Nothing else is kept, so a report can't
    carry addresses, destinations or secrets, and it can't grow past HEALTH_SAMPLES per node."""

    def __init__(self):
        self.samples = collections.OrderedDict()  # node name -> deque of [when, ok, ms]
        self.next_at = 0.0
        self.cursor = 0  # the node the next round starts at, so no node is starved by the budget

    def add(self, name, ms, when):
        if name not in self.samples:
            if len(self.samples) >= HEALTH_NODES:  # forget the least recently used node
                self.samples.popitem(last=False)
            self.samples[name] = collections.deque(maxlen=HEALTH_SAMPLES)
        self.samples[name].append([int(when), 0 if ms is None else 1, ms])

    def keep(self, names):
        for name in [n for n in self.samples if n not in names]:  # renamed or removed nodes
            del self.samples[name]

    def report(self, names):
        return [{"name": n, "samples": [list(x) for x in self.samples[n]]}
                for n in names if n in self.samples]

HEALTH = Health()

def sample_health(st):
    """Probe through Clash or the authenticated WireGuard listener. One probe at a time, each
    with a strict timeout, and a round stops at HEALTH_BUDGET so it never holds the agent up for long.
    Returns False when there is no Clash API to measure through (nothing is recorded then)."""
    if not st.s.get("api_secret"):
        return False
    api, deadline = ClashAPI(st.s), time.time() + HEALTH_BUDGET
    HEALTH.keep({n["name"] for n in st.nodes})
    if not st.nodes:
        return True
    start = HEALTH.cursor % len(st.nodes)  # carry on where the last round ran out of time
    probed = 0
    for node in st.nodes[start:] + st.nodes[:start]:
        timeout = min(HEALTH_TIMEOUT, deadline - time.time())
        if timeout < 0.5:  # out of budget: the nodes left keep the samples they already have
            break
        when = time.time()
        try:
            if node.get("wg"):
                rc, out, _ = probe_curl(via(st.s, node), HEALTH_URL,
                                        ["-o", os.devnull, "-w", "%{http_code} %{time_total}"], timeout)
                parts = out.split()
                ms = (max(1, round(float(parts[1]) * 1000))
                      if not rc and len(parts) == 2 and parts[0] == "204" else None)
            else:
                ms = api.delay("direct" if node.get("direct") else "out-" + node["name"], timeout)
        except (OSError, ValueError):
            ms = None
        HEALTH.add(node["name"], ms, when)
        probed += 1
    HEALTH.cursor = (start + probed) % len(st.nodes)
    return True

def probe_curl(node, url, extra, timeout):
    """One bounded curl through this node. The proxy login goes in on stdin, so it never shows up in
    the process list."""
    if timeout <= 0:
        return 124, "", "timed out"
    cmd = ["curl", "-q", "-sS", "--max-time", "%.3f" % max(0.001, timeout)] + extra
    cfg = None
    if not node.get("direct"):
        cmd += ["--noproxy", "", "--socks5-hostname", hostport(node["host"], node["port"]), "-K", "-"]
        cfg = 'proxy-user = "%s"\n' % curl_quote(node["user"] + ":" + node["pass"])
    # Leave curl time to emit partial transfer metrics when its speed-test timer expires.
    return run(cmd + [url], cfg, timeout + (5 if SPEED_FORMAT in extra else 0))

def speed_moved(rc, out):
    """(bytes moved, seconds spent moving them, problem) from one probe_curl. curl 28 is a transfer
    the time limit cut short and 63 one the size limit cut short; both still measured something."""
    parts = out.split()
    if rc not in (0, 28, 63) or len(parts) != 5:
        return 0, 0.0, "the speed test couldn't reach the endpoint"
    if not re.fullmatch("[0-9]{3}", parts[0]):
        return 0, 0.0, "the speed test couldn't read its result"
    if not parts[0].startswith("2"):
        return 0, 0.0, "the speed test endpoint answered %s" % parts[0]
    try:
        moved = float(parts[1]) + float(parts[2])
        total, connect = float(parts[3]), float(parts[4])
    except ValueError:
        return 0, 0.0, "the speed test couldn't read its result"
    spent = total - connect  # time actually spent moving bytes, without the connect
    return int(moved), (spent if spent > 0 else total), ""

def speed_test(node):
    """Download, upload and latency through one node, within fixed caps. Returns only aggregate numbers
    and a short problem: the endpoint is a constant, so nothing about where traffic went is kept."""
    deadline = time.time() + 2 * SPEED_SECS + 15

    def left(cap):
        return max(1, min(cap, deadline - time.time()))

    latency = None
    rc, out, _ = probe_curl(node, SPEED_DOWN % 1, ["-o", os.devnull, "-w", "%{http_code} %{time_total}"],
                             left(SPEED_LATENCY_TIMEOUT))
    parts = out.split()
    if rc == 0 and len(parts) == 2 and parts[0].startswith("2"):
        try:
            latency = max(1, int(round(float(parts[1]) * 1000)))
        except ValueError:
            latency = None
    rc, out, _ = probe_curl(node, SPEED_DOWN % SPEED_DOWN_CAP,
                             ["-o", os.devnull, "--max-filesize", str(SPEED_DOWN_CAP), "-w", SPEED_FORMAT],
                             left(SPEED_SECS))
    moved, spent, problem = speed_moved(rc, out)
    down = int(moved * 8 / spent) if not problem and moved >= SPEED_MIN_BYTES and spent > 0 else 0
    if not down and not problem:
        problem = "the speed test endpoint is limiting this server right now"
    up, up_problem, fd, piece = 0, "", None, None
    try:
        fd, piece = tempfile.mkstemp(dir=D, prefix=".speed.")
        os.ftruncate(fd, SPEED_UP_CAP)  # a file of zeros, without writing them
        os.close(fd)
        fd = None
        rc, out, _ = probe_curl(node, SPEED_UP,
                                ["-X", "POST", "-H", "Content-Type: application/octet-stream",
                                 "-H", "Expect:", "-T", piece, "-o", os.devnull, "-w", SPEED_FORMAT], left(SPEED_SECS))
        sent, spent, up_problem = speed_moved(rc, out)
        if not up_problem and sent >= SPEED_MIN_BYTES and spent > 0:
            up = int(sent * 8 / spent)
        elif not up_problem:
            up_problem = "the upload test sent too little to measure"
    except OSError:
        up_problem = "the upload test couldn't create its test file"
    finally:
        if fd is not None:
            os.close(fd)
        if piece:
            try:
                os.unlink(piece)
            except OSError:
                pass
    return {"down": down, "up": up, "latency": latency, "problem": problem or up_problem}

class Speed:
    """One speed test at a time, on its own thread, so measuring never holds the mutation lock or the
    heartbeat. Only aggregate numbers are kept: bit/s, milliseconds, when, and a short problem. The
    last SPEED_KEEP node results stay in memory and ride along with the next report."""

    def __init__(self):
        self.lock = threading.Lock()
        self.thread = None
        self.job = None  # {"id", "node", "at"} for the test in flight or the last one started
        self.results = collections.OrderedDict()  # node name -> {"at", "down", "up", "latency", "problem"}

    def running(self):
        return self.thread is not None and self.thread.is_alive()

    def start(self, node, job):
        """Start one test through this node. Returns a reason when it doesn't start."""
        with self.lock:
            if self.running():
                return "A speed test is already running."
            self.job = {"id": job, "node": node["name"], "at": int(time.time())}
            self.thread = threading.Thread(target=self.work, args=(node["name"], dict(node)), daemon=True)
            self.thread.start()
        return ""

    def work(self, name, node):
        try:
            result = speed_test(node)
        except Exception:  # a test that breaks is a result, not a crash of the agent
            result = {"down": 0, "up": 0, "latency": None, "problem": "the speed test didn't finish"}
        result["at"] = int(time.time())
        with self.lock:
            if name not in self.results and len(self.results) >= SPEED_KEEP:
                self.results.popitem(last=False)  # forget the node tested longest ago
            self.results[name] = result
            self.results.move_to_end(name)

    def report(self):
        with self.lock:
            return {"job": dict(self.job) if self.job else None,
                    "running": self.running(),
                    "results": [dict(result, name=name) for name, result in self.results.items()]}

SPEED = Speed()

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def agent_request(origin, path, body, key=""):
    parsed = urllib.parse.urlsplit(origin)
    if parsed.scheme != "https" or not parsed.hostname or parsed.path or parsed.username or parsed.query or parsed.fragment:
        raise Fail("Use an HTTPS control origin without a path.")
    request = urllib.request.Request(origin + "/agent/" + path, json.dumps(body).encode(),
                                     {"Authorization": key, "Content-Type": "application/json", "User-Agent": "ContiNET-Agent/" + VERSION})
    with urllib.request.build_opener(NoRedirect).open(request, timeout=25) as response:
        return json.load(response)


def enroll(origin):
    if os.path.exists(AGENT_PATH):
        raise Fail("Already enrolled.")
    invite = getpass.getpass("One-time enrollment code: ").strip()
    if not re.fullmatch(r"[a-f0-9]{64}", invite):
        raise Fail("Invalid enrollment code.")
    key = secrets.token_hex(32)
    try:
        result = agent_request(origin.rstrip("/"), "register", {"invite": invite, "key": key})
    except (OSError, ValueError):
        raise Fail("Enrollment failed. Check the origin and get a new one-time code if needed.") from None
    save_json(AGENT_PATH, {"origin": origin.rstrip("/"), "id": result["id"], "key": key})


def agent_report(st, settings):
    live, usage = guard_status(), load_usage()
    nodes, links = [], []
    for node in st.nodes:
        item = {k: node[k] for k in ("name", "cc", "limit", "direct") if k in node}
        item["auto"] = bool(node.get("auto"))
        item["base"] = node_base(node)
        item["kind"] = "direct" if node.get("direct") else "wireguard" if node.get("wg") else "socks5"
        if node.get("wg"):
            item["wg"] = True
        stats = live.get("nodes", {}).get(node["name"])
        item["live"] = ({k: stats[k] for k in ("open", "idle", "limit", "peak", "freed", "full_ago")
                         if k in stats and (stats[k] is None or isinstance(stats[k], int))} if stats else None)
        nodes.append(item)
    for sub in st.subs:
        rec = sub_usage(sub, usage)
        stats = live.get("subs", {}).get(sub["id"], {})
        if (stats.get("epoch", 0) != sub.get("epoch", 0) or stats.get("start", rec["start"]) != rec["start"]
                or stats.get("generation") != rec.get("generation")):
            stats = {}
        period = datetime.datetime.strptime(rec["start"], "%Y-%m-%d").replace(tzinfo=datetime.timezone.utc)
        links.append(dict(id=sub["id"], token=sub["token"], name=sub["name"], nodes=sub["nodes"],
                          auto=sub.get("auto", False), limit=sub.get("devices") or 0,
                          bytes=round((sub.get("quota_gb") or 0) * GIB), day=sub.get("reset_day") or 1,
                          period=rec.get("term") or int(period.timestamp()), used=rec["up"] + rec["down"],
                          selection=sub.get("selection"), epoch=sub.get("epoch", 0),
                          urls=st.links(sub), devices=[d[0] for d in stats.get("devices", [])],
                          idle=[d[2] for d in stats.get("devices", [])], since=stats.get("since", [])))
    return dict(version=VERSION, capabilities={"wireguard": True}, nodes=nodes, nord=st.nord_public(),
                healthy=live.get("ok", False),
                links=links, health=HEALTH.report([n["name"] for n in st.nodes]), speed=SPEED.report(),
                done=settings.get("done", []), failed=settings.get("failed", []),
                revision=settings.get("revision", 0))


def reconcile(st, rows):
    old = {s["id"]: s for s in st.subs}
    result = []
    if len({r["id"] for r in rows}) != len(rows):
        raise Fail("Control server returned duplicate links.")
    for row in rows:
        if not TOKEN_RE.fullmatch(row["token"]) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", row["id"]):
            raise Fail("Invalid managed link.")
        sub = old.get(row["id"], {"id": row["id"], "nodes": [], "creds": {}})
        if sub.get("token") != row["token"]:
            sub["creds"] = {}
        if sub.get("selection") == row["selection"]:
            # Locally added or renamed countries must keep their original keys.
            wanted = sub["nodes"]
        elif row.get("all"):
            wanted = [n["name"] for n in st.nodes]
        else:
            wanted = row["nodes"]
        period = datetime.datetime.fromtimestamp(row["period"], datetime.timezone.utc).date()
        sub.update(name=row["name"], token=row["token"], auto=row["auto"], devices=row["limit"],
                   reset_day=row["day"], quota_gb=row["bytes"] / GIB, disabled=not row["enabled"],
                   expires=row.get("expires") or 0, epoch=row["epoch"], selection=row["selection"],
                   legacy=row.get("legacy", False), peer_bytes=row["peerBytes"], peer_period=period.isoformat())
        if row.get("termStart"):
            sub.update(term_start=row["termStart"], term_end=row["termEnd"], carry_from=row.get("carryFrom"))
        st.sync_sub(sub, wanted)
        result.append(sub)
    st.subs = result


def speed_command(settings, command):
    """Queue a bounded speed test for one node. It runs in the background, so the numbers ride the next
    report and nothing about the node is written down."""
    name = str((command.get("body") or {}).get("node", "")).strip()
    try:
        st = State()
        reason = SPEED.start(via(st.s, st.node(name)), command["id"])
    except Fail as e:
        reason = str(e)
    if reason:
        print("Speed test not started: " + reason, file=sys.stderr, flush=True)
        settings["failed"].append(command["id"])
    else:
        settings["done"].append(command["id"])
    save_json(AGENT_PATH, settings)

def sync_agent():
    # A manual sync and the daemon must not fetch the same commands at once.
    # Keep this lock separate from the guard's state lock during network I/O.
    fd = os.open(D, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        return sync_once()
    finally:
        os.close(fd)


def sync_once():
    settings = load(AGENT_PATH)
    with Locked():
        report = agent_report(State(), settings)
    response = agent_request(settings["origin"], "sync", report, settings["key"])
    with Locked():
        st = State()
        rows = response["settings"]
        if not settings.get("imported"):
            for sub in st.subs:
                row = next((r for r in rows if r["id"] == sub["id"]), None)
                if not row or row["token"] != sub["token"] or row["nodes"] != sub["nodes"]:
                    raise Fail("Migration incomplete.")
        previous = json.dumps([st.s, st.subs], sort_keys=True)
        days = {x["id"]: x.get("reset_day", 1) for x in st.subs}
        reconcile(st, rows)
        st.s.update(subscription_origin=response["subscriptionOrigin"], panel=False)
        if previous != json.dumps([st.s, st.subs], sort_keys=True):
            # Changing the reset date must not itself clear already counted bytes.
            usage, changed = load_usage(), False
            for sub in st.subs:
                rec = usage["subs"].get(sub["id"])
                if rec and not sub.get("term_start") and days.get(sub["id"]) != sub["reset_day"]:
                    rec["start"] = sub["peer_period"]
                    changed = True
            if changed:
                save_json(USAGE_PATH, usage)
            st.commit()
        if os.path.isdir(os.path.dirname(FLEET_SEATS)):
            leases = {row["id"]: row["remote"] for row in rows if row["remote"]}
            save_json(FLEET_SEATS, {"until": time.time() + 150, "links": leases})
        # If an acknowledgement is still in the returned queue, send it
        # again without replaying the command, including after a restart.
        queued = {c["id"] for c in response["commands"]}
        done = [key for key in settings.get("done", []) if key in queued]
        failed = [key for key in settings.get("failed", []) if key in queued]
        updated = dict(settings, imported=True, revision=response["revision"], done=done, failed=failed)
        if updated != settings:
            save_json(AGENT_PATH, updated)
        settings = updated
    # Commands run one at a time, each under the lock. A speed test is handed to its own thread instead,
    # so measuring a node never holds the lock or the heartbeat up.
    seen = set(done + failed)
    processed = False
    for command in response["commands"]:
        if command["id"] in seen:
            continue
        seen.add(command["id"])
        processed = True
        if command.get("path") == "speed":
            speed_command(settings, command)
            continue
        # Never repeat a mutation if the agent stops between commit and ACK.
        # A command interrupted during execution will instead be marked failed.
        settings["failed"].append(command["id"])
        save_json(AGENT_PATH, settings)
        try:
            with Locked():
                Panel.change(State(), command["method"], command["path"].split("/"), command.get("body", {}))
        except (Fail, ValueError, OSError):
            continue
        settings["failed"].remove(command["id"])
        settings["done"].append(command["id"])
        save_json(AGENT_PATH, settings)
    return processed


def cmd_agent():
    delay, followup = AGENT_INTERVAL, False
    while True:
        started = time.monotonic()
        try:
            processed = sync_agent()
            delay = AGENT_INTERVAL
            interval = AGENT_ACK_INTERVAL if processed else AGENT_INTERVAL
        except Exception:
            print("Agent sync failed; retrying in %d seconds." % delay, file=sys.stderr, flush=True)
            processed, interval = False, delay
            delay = min(60, delay * 2)
        # Report a command result before any slow health probes. Even a busy
        # queue or a controller outage must not starve scheduled health checks.
        if (not processed or followup) and time.time() >= HEALTH.next_at:
            HEALTH.next_at = time.time() + HEALTH_EVERY
            try:
                sample_health(State())
            except Exception:
                print("Agent health check failed; trying again in five minutes.", file=sys.stderr, flush=True)
        followup = processed
        time.sleep(max(1, started + interval - time.monotonic()))


def cmd_guard():
    if not load(S_PATH).get("api_secret"):
        raise Fail("The guard needs a newer setup. Run setup.sh again.")
    g, last_err, stop = Guard(), None, threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    print("Guard watching connections", flush=True)
    while not stop.is_set():
        now, err = time.time(), None
        try:
            status = g.tick(now)
        except (OSError, ValueError) as e:  # sing-box restarting, or not answering
            status, err = {"time": now, "ok": False, "error": "sing-box isn't answering the guard."}, repr(e)
            g.totals = None
        except Exception as e:  # keep guarding; the details go to the service log
            status, err = {"time": now, "ok": False, "error": "The guard hit a problem: %s" % e}, repr(e)
        if err and err != last_err:
            print("guard: %s" % err, file=sys.stderr, flush=True)
        last_err = err
        try:
            write_file(GUARD_STATUS, json.dumps(status), 0o640, None)
        except OSError:
            pass
        stop.wait(max(0.2, 1 - (time.time() - now)))
    if g.pending:
        g.flush(refresh=False)


def cmd_uninstall():
    if input("Remove the VPN from this server? [y/N] ").strip().lower() != "y":
        print("Nothing changed.")
        return
    agent_only = load(S_PATH, {}).get("agent_only")
    for name in (["vpn-agent", SVC_GUARD, SVC_SB] + ([] if agent_only else [SVC_PANEL, SVC_CADDY])):
        svc("stop", name)
        svc("disable", name)
        path = "/etc/systemd/system/%s.service" % name
        if os.path.exists(path):
            os.unlink(path)
    run(["systemctl", "daemon-reload"])
    for path in ([SB, "/etc/sysctl.d/99-vpn-bbr.conf"] + ([] if agent_only else [CADDY])):
        if os.path.exists(path):
            os.unlink(path)
    for path in (["/var/lib/vpn"] + ([] if agent_only else [WEB, os.path.dirname(CADDYFILE)])):
        shutil.rmtree(path, ignore_errors=True)
    if input("Also delete the keys and countries in %s? Your links stop working for good. [y/N] "
             % D).strip().lower() == "y":
        shutil.rmtree(D, ignore_errors=True)
        print("Deleted %s." % D)
    else:
        print("Kept %s, so running setup.sh again brings back the same links." % D)
    os.unlink(os.path.abspath(sys.argv[0]))
    print("The VPN is removed.")


def main(argv):
    cmd, args = (argv[1] if len(argv) > 1 else ""), argv[2:]
    one = args[0] if args else None
    if cmd == "serve":
        if load(AGENT_PATH, {}).get("imported"):
            raise Fail("This server is managed by the control plane.")
        return cmd_serve()
    if cmd == "agent":
        return cmd_agent()
    if cmd == "agent-sync":
        try:
            return sync_agent()
        except Exception:
            raise Fail("Could not sync the managed server. Check the control origin and enrollment.") from None
    if cmd == "guard":
        return cmd_guard()
    if os.geteuid() != 0:
        raise Fail("Run as root first: sudo -i")
    if cmd == "backup" and len(args) <= 1:
        return cmd_backup(one)
    if cmd == "restore" and 1 <= len(args) <= 2 and args[1:] in ([], ["--yes"]):
        return cmd_restore(one, yes=args[1:] == ["--yes"])
    if cmd == "agent-init":
        if not State().s.get("agent_only"):
            raise Fail("This command is only for fresh managed servers.")
        return State().commit()
    if cmd == "enroll" and len(args) == 1:
        return enroll(args[0])
    simple = {"list": cmd_list, "test": cmd_test, "status": cmd_status, "restart": cmd_restart, "usage": cmd_usage,
              "update": cmd_update, "init": cmd_init, "uninstall": cmd_uninstall}
    if cmd in simple and not args:
        return simple[cmd]()
    if cmd == "add" and len(args) <= 1:
        return cmd_add(one)
    if cmd in ("change", "remove") and one:
        return {"change": cmd_change, "remove": cmd_remove}[cmd](one)
    if cmd == "rename" and len(args) == 2:
        return cmd_rename(*args)
    if cmd == "setup-proxy" and len(args) <= 1:  # used by setup.sh
        return cmd_setup_proxy(one)
    if cmd == "remove-yes" and one:  # used by scripts
        return cmd_remove(one, yes=True)
    if cmd == "sub" and len(args) <= 1:
        return cmd_sub(one)
    if cmd == "links" and 1 <= len(args) <= 2:
        return cmd_links(one, args[1] if len(args) > 1 else None)
    if cmd == "panel":
        return cmd_panel(args)
    if cmd == "wg":
        return cmd_wg(args)
    if cmd == "nord":
        return cmd_nord(args)
    if cmd == "setup-nord" and len(args) <= 1:  # used by setup.sh
        return cmd_setup_nord(one)
    if cmd == "limit" and 1 <= len(args) <= 2:
        return cmd_limit(*args)
    if cmd == "devices" and 1 <= len(args) <= 2:
        return cmd_devices(*args)
    if cmd == "quota" and 1 <= len(args) <= 3:
        return cmd_quota(*args)
    if cmd in ("version", "--version"):
        return print("ContiNET %s" % VERSION)
    print(USAGE)


if __name__ == "__main__":
    try:
        main(sys.argv)
    except Fail as e:
        print(e, file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print()
        sys.exit(130)
VPN_PY_EOF
chmod 755 "$VPN.new" && mv -f "$VPN.new" "$VPN"

say "Creating the service users and folders"
mkuser() {
  id -u "$1" >/dev/null 2>&1 && return 0
  local nl; nl=$(command -v nologin 2>/dev/null || echo /bin/false)
  useradd --system --user-group --no-create-home --home-dir /var/lib/vpn --shell "$nl" "$1"
}
mkuser vpn
mkdir -p /etc/vpn /var/lib/vpn/sing-box
# Keep the same inode on upgrades and allow the guard to lock even under umask 077.
if [ ! -e /etc/vpn/.lock ]; then (umask 077; set -C; : > /etc/vpn/.lock); fi
chown -R vpn:vpn /etc/vpn /var/lib/vpn/sing-box; chmod 700 /etc/vpn /var/lib/vpn/sing-box
if [ -n "$CONTINET_CONTROL" ] && [ "$existing" = no ]; then
  # Restrictive root umasks can leave the parent inaccessible to sing-box.
  chgrp vpn /var/lib/vpn
  chmod 750 /var/lib/vpn
fi
if [ -z "$CONTINET_CONTROL" ]; then
  mkuser vpn-web
  mkdir -p /etc/vpn-web /var/lib/vpn/caddy /var/www/vpn-sub
  chown root:vpn-web /etc/vpn-web; chmod 750 /etc/vpn-web
  chown vpn-web:vpn-web /var/lib/vpn/caddy; chmod 700 /var/lib/vpn/caddy; chmod 755 /var/lib/vpn
  chown -R vpn:vpn-web /var/www/vpn-sub; chmod 2750 /var/www/vpn-sub
  find /var/www/vpn-sub -type f -exec chmod 640 {} + 2>/dev/null || true
fi

# Do not replace the running engine, detected address, ports, keys or legacy
# Caddy configuration during an in-place migration.
if [ "$existing" = no ]; then
say "Getting VPN software"
"$VPN" update

say "Making keys and settings"
SERVER_NAME="$SERVER_NAME" PANEL="$PANEL" PANEL_PASSWORD="$PANEL_PASSWORD" REALITY_SNI="$REALITY_SNI" \
  HY2="$HY2" HY2_SNI="$HY2_SNI" VLESS_PORT="$VLESS_PORT" HY2_PORT="$HY2_PORT" SUB_PORT="$SUB_PORT" \
  SUB_HTTP_PORT="$SUB_HTTP_PORT" PANEL_PORT="$PANEL_PORT" API_PORT="$API_PORT" SUB_DOMAIN="$SUB_DOMAIN" \
  PUBLIC_IP="$PUBLIC_IP" "$VPN" init
[ -n "$CONTINET_CONTROL" ] || /usr/local/bin/caddy adapt --config /etc/vpn-web/Caddyfile --adapter caddyfile >/dev/null 2>&1 ||
  die "Caddy didn't accept its settings. Check SUB_DOMAIN and the ports."

fi

say "Setting up the services"
cat > /etc/systemd/system/vpn-sing-box.service <<'EOF'
[Unit]
Description=ContiNET VPN server (sing-box)
After=network-online.target
Wants=network-online.target

[Service]
User=vpn
Group=vpn
ExecStart=/usr/local/bin/sing-box run -c /etc/vpn/sing-box.json -D /var/lib/vpn/sing-box
ExecReload=/bin/kill -HUP $MAINPID
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
Restart=on-failure
RestartSec=5
LimitNOFILE=1048576

[Install]
WantedBy=multi-user.target
EOF
if [ -z "$CONTINET_CONTROL" ]; then
cat > /etc/systemd/system/vpn-caddy.service <<'EOF'
[Unit]
Description=ContiNET links and panel (Caddy)
After=network-online.target
Wants=network-online.target

[Service]
User=vpn-web
Group=vpn-web
Environment=XDG_DATA_HOME=/var/lib/vpn/caddy XDG_CONFIG_HOME=/var/lib/vpn/caddy
ExecStart=/usr/local/bin/caddy run --config /etc/vpn-web/Caddyfile --adapter caddyfile
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/vpn-panel.service <<'EOF'
[Unit]
Description=ContiNET web panel
After=network.target

[Service]
User=vpn
Group=vpn
Environment=PYTHONUNBUFFERED=1
ExecStart=/usr/local/bin/vpn serve
NoNewPrivileges=yes
ProtectHome=yes
PrivateTmp=yes
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
fi
cat > /etc/systemd/system/vpn-guard.service <<'EOF'
[Unit]
Description=ContiNET guard (thread, device and data limits)
After=vpn-sing-box.service

[Service]
User=vpn
Group=vpn
Environment=PYTHONUNBUFFERED=1
ExecStart=/usr/local/bin/vpn guard
RuntimeDirectory=vpn-guard
RuntimeDirectoryMode=0750
NoNewPrivileges=yes
ProtectHome=yes
PrivateTmp=yes
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
if [ -n "$CONTINET_CONTROL" ]; then
  cat > /etc/systemd/system/vpn-agent.service <<'EOF'
[Unit]
Description=ContiNET managed server
After=network-online.target vpn-sing-box.service
[Service]
User=vpn
Group=vpn
ExecStart=/usr/local/bin/vpn agent
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
Restart=always
RestartSec=10
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  [ -f /etc/vpn/agent.json ] || "$VPN" enroll "$CONTINET_CONTROL"
  if [ "$existing" = no ] || [ ! -f /etc/vpn/sing-box.json ]; then
    "$VPN" agent-init
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
      ufw allow "$VLESS_PORT/tcp" >/dev/null
      if [ "$HY2" = yes ]; then ufw allow "$HY2_PORT/udp" >/dev/null; fi
    fi
  fi
  systemctl enable --now vpn-sing-box
  was_running=no
  if systemctl is-active --quiet vpn-agent; then
    was_running=yes
    systemctl stop vpn-agent
  fi
  # Import once before retiring the old panel. A failed sync leaves Caddy,
  # the existing subscription files and the running sing-box instance intact.
  if ! runuser -u vpn -- "$VPN" agent-sync; then
    if [ "$was_running" = yes ]; then systemctl start vpn-agent; fi
    die "Sync failed. Check the control service and rerun this command."
  fi
  if [ -f /etc/systemd/system/vpn-panel.service ]; then
    systemctl disable --now vpn-panel
  fi
  systemctl enable vpn-guard vpn-agent
  systemctl restart vpn-guard vpn-agent
  systemctl is-active --quiet vpn-guard && systemctl is-active --quiet vpn-agent ||
    die "The managed services did not start. Check their service status."
  say "Managed server enrolled"
  exit 0
fi
systemctl daemon-reload

say "Checking ports"
systemctl stop vpn-guard vpn-panel vpn-caddy vpn-sing-box 2>/dev/null || true
port_user() {  # t|u PORT -> name of the program listening there, or nothing
  ss -H -l"$1"np "sport = :$2" 2>/dev/null | grep -o 'users:(("[^"]*"' | head -1 | cut -d'"' -f2 || true
}
if command -v ss >/dev/null 2>&1; then
  checks=("t $VLESS_PORT" "t $SUB_PORT" "t $SUB_HTTP_PORT" "t $PANEL_PORT" "t $API_PORT")
  [ "$HY2" = yes ] && checks+=("u $HY2_PORT")
  for c in "${checks[@]}"; do
    read -r proto port <<< "$c"
    label="$port/$([ "$proto" = t ] && echo TCP || echo UDP)"
    who=$(port_user "$proto" "$port")
    [ -n "$who" ] || continue
    case "$who" in
      sing-box|caddy)  # an earlier, single-file version of this VPN used the stock service names
        echo "Port $label is used by an older $who service. Switching it over to vpn-$who."
        systemctl disable --now "$who" >/dev/null 2>&1 || true
        sleep 1
        [ -z "$(port_user "$proto" "$port")" ] || die "Port $label is still in use by $who. Stop it, then run this again." ;;
      *) die "Port $label is already used by $who. Free it, or pick another port at the top of setup.sh." ;;
    esac
  done
fi

ports=("$VLESS_PORT/tcp" "$SUB_PORT/tcp" "$SUB_HTTP_PORT/tcp"); [ "$HY2" = yes ] && ports+=("$HY2_PORT/udp")
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  say "Opening ports in ufw"
  for p in "${ports[@]}"; do ufw allow "$p" >/dev/null; done
fi

if [ "$BBR" = yes ]; then
  say "Turning on BBR"
  modprobe tcp_bbr 2>/dev/null || true
  printf 'net.core.default_qdisc=fq\nnet.ipv4.tcp_congestion_control=bbr\n' > /etc/sysctl.d/99-vpn-bbr.conf
  sysctl -p /etc/sysctl.d/99-vpn-bbr.conf >/dev/null 2>&1 || echo "(BBR isn't available on this kernel; skipping.)"
fi

say "Starting everything"
"$VPN" restart

say "Adding proxy countries"
added=0
while IFS= read -r line; do
  line="${line#"${line%%[![:space:]]*}"}"; line="${line%"${line##*[![:space:]]}"}"
  [ -n "$line" ] || continue
  printf '%s\n' "$line" | "$VPN" setup-proxy "$PROXY_LIMIT"
  added=1
done <<< "$PROXIES"
if [ "$added" = 0 ] && [ -t 0 ] && [ "$(python3 -c 'import json; print(len(json.load(open("/etc/vpn/nodes.json"))))')" = 1 ]; then
  echo "Add your SOCKS5 proxies. Each is named after the country it exits in (you can also do this later in the panel)."
  while read -rsp "Proxy as host:port:user:pass or user:pass@host:port (hidden; just Enter to finish): " p && [ -n "$p" ]; do
    echo
    printf '%s\n' "$p" | "$VPN" setup-proxy "$PROXY_LIMIT" || true
  done
  echo
fi

if [ -n "$NORD_USER$NORD_PASS$NORD_PLACES" ]; then
  say "Adding NordVPN proxies"
  printf '%s\n%s\n' "$NORD_USER" "$NORD_PASS" | "$VPN" setup-nord "$NORD_PLACES" || echo "(Some NordVPN places weren't added; see above.)"
fi

say "Checking exits"
"$VPN" test
say "Your subscription links"
sleep 5
"$VPN" sub
if [ "$PANEL" = yes ]; then say "Your web panel"; "$VPN" panel; fi
echo
echo "ContiNET is ready. If your cloud provider has its own firewall, open: TCP $VLESS_PORT, TCP $SUB_PORT, TCP $SUB_HTTP_PORT$([ "$HY2" = yes ] && echo ", UDP $HY2_PORT")."
echo "Later: vpn list | vpn add | vpn rename NAME NEW | vpn remove NAME | vpn sub | vpn panel | vpn usage | vpn limit NAME N | vpn status"
