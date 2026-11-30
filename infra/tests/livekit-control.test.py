import http.client
import importlib.util
from contextlib import closing
from pathlib import Path
from socketserver import TCPServer
from threading import Thread
import unittest


spec = importlib.util.spec_from_file_location(
    "livekit_control", Path(__file__).resolve().parents[1] / "livekit-control" / "control.py"
)
control = importlib.util.module_from_spec(spec)
spec.loader.exec_module(control)


class LiveKitControlTest(unittest.TestCase):
    def test_only_the_fixed_container_and_actions_reach_docker(self):
        calls = []
        with TCPServer(("127.0.0.1", 0), control.Controller) as server:
            server.container = "stackcall-test-livekit-1"
            server.execute = calls.append
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            self.addCleanup(worker.join, 2)
            try:
                for method, path, body, expected in [
                    ("POST", "/start", None, 204),
                    ("POST", "/stop", None, 204),
                    ("POST", "/start?container=other", None, 404),
                    ("POST", "/v1.44/containers/json", None, 404),
                    ("POST", "/stop", b"a", 400),
                    ("GET", "/start", None, 501),
                ]:
                    with closing(http.client.HTTPConnection(*server.server_address, timeout=2)) as client:
                        client.request(method, path, body)
                        response = client.getresponse()
                        response.read()
                        self.assertEqual(response.status, expected, (method, path))
            finally:
                server.shutdown()

        docker = ["/usr/bin/docker", "--host=unix:///var/run/docker.sock"]
        self.assertEqual(calls, [
            docker + ["start", "--", "stackcall-test-livekit-1"],
            docker + ["stop", "--time=5", "--", "stackcall-test-livekit-1"],
        ])
        with self.assertRaises(ValueError):
            control.command("--all", "/stop")


if __name__ == "__main__":
    unittest.main()
