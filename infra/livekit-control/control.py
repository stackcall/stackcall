#!/usr/bin/env python3
import os
import re
import socket
import socketserver
import subprocess
from http.server import BaseHTTPRequestHandler


def command(container, action):
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*-livekit-1", container):
        raise ValueError("Configure o nome exato do contêiner LiveKit no host.")
    docker = ["/usr/bin/docker", "--host=unix:///var/run/docker.sock"]
    if action == "/start":
        return docker + ["start", "--", container]
    if action == "/stop":
        return docker + ["stop", "--time=5", "--", container]
    raise ValueError("Ação desconhecida.")


class Controller(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(2)
        super().setup()

    def log_message(self, *_args):
        pass

    def do_POST(self):
        if self.path not in ("/start", "/stop"):
            self.send_error(404)
            return
        if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
            self.send_error(400)
            return
        try:
            self.server.execute(command(self.server.container, self.path))
        except (OSError, subprocess.SubprocessError):
            self.send_error(502)
            return
        self.send_response(204)
        self.end_headers()


def run_docker(args):
    subprocess.run(args, check=True, timeout=7, env={"PATH": "/usr/bin:/bin"},
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main():
    container = os.environ.get("STACKCALL_LIVEKIT_CONTAINER", "stackcall-selfhost-livekit-1")
    command(container, "/start")
    if os.environ.get("LISTEN_PID") != str(os.getpid()) or os.environ.get("LISTEN_FDS") != "1":
        raise SystemExit("Inicie o controlador pelo socket systemd.")
    with socketserver.UnixStreamServer("", Controller, bind_and_activate=False) as server:
        server.socket.close()
        server.socket = socket.socket(fileno=3)
        server.container = container
        server.execute = run_docker
        server.serve_forever()


if __name__ == "__main__":
    main()
