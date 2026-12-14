FROM python:3.12-slim
RUN apt-get update -qq && apt-get install -y --no-install-recommends curl ca-certificates openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /tests
COPY src/vpn.py src/vpn.py
# Exercise the same sing-box-only install path used on fresh managed servers.
ARG SINGBOX_VERSION=1.12.0
RUN CONTINET_CONTROL=https://admin.example.test python3 -B src/vpn.py update && test ! -e /usr/local/bin/caddy
COPY platform/tests/fleet_e2e.py platform/tests/fleet_e2e.py
USER nobody
CMD ["python3","-B","platform/tests/fleet_e2e.py"]
