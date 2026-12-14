import json
import os
import pathlib
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.request


ROOT = pathlib.Path(__file__).resolve().parent.parent


class RouteTests(unittest.TestCase):
    def test_scan_distinguishes_existing_unreadable_and_new_files(self):
        with tempfile.TemporaryDirectory(prefix="commonroom-route-") as temp:
            directory = pathlib.Path(temp)
            project = directory / "project"
            project.mkdir()
            for index in range(301):
                (project / f"file-{index:03}.ts").write_text(f"const n = {index};\n")
            (project / "notes.lock").write_text("existing lock file\n")
            (project / "later.ts").write_bytes(b"\x00binary for first scan")
            (project / "review.ts").write_text("const oldLine = true;\n")
            config = directory / "projects.json"
            config.write_text(json.dumps({"projects": [{"id": "scan-test", "name": "Scan test", "directory": str(project)}]}))
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            env = dict(os.environ, NODE_ENV="production", PORT=str(port), LOCAL_DEV_DASHBOARD_CONFIG=str(config), COMMONROOM_STATE_PATH=str(directory / "state.json"))
            server = subprocess.Popen(["node", str(ROOT / "server.mjs")], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            base = f"http://127.0.0.1:{port}"

            def get(endpoint):
                with urllib.request.urlopen(base + endpoint, timeout=20) as response:
                    return json.load(response)

            try:
                for _ in range(50):
                    try:
                        get("/api/projects")
                        break
                    except OSError:
                        time.sleep(0.1)
                else:
                    self.fail("server did not start")
                self.assertEqual(len(get("/api/tree?project=scan-test")["tree"]), 303)
                get("/api/file?project=scan-test&path=file-300.ts")
                get("/api/file?project=scan-test&path=notes.lock")
                (project / "later.ts").write_text("const readable = true;\n")
                get("/api/file?project=scan-test&path=later.ts")
                self.assertEqual(get("/api/review?project=scan-test")["pendingCount"], 0)
                (project / "delayed-new.ts").write_bytes(b"\x00new binary file")
                get("/api/tree?project=scan-test")
                self.assertEqual(get("/api/review?project=scan-test")["pendingCount"], 0)
                (project / "delayed-new.ts").write_text("const nowReadable = true;\n")
                get("/api/file?project=scan-test&path=delayed-new.ts")
                self.assertEqual(get("/api/review?project=scan-test")["pendingCount"], 1)
                (project / "new.ts").write_text("const created = true;\n")
                get("/api/file?project=scan-test&path=new.ts")
                self.assertEqual(get("/api/review?project=scan-test")["pendingCount"], 2)
                (project / "review.ts").write_text("const newLine = false;\n")
                get("/api/tree?project=scan-test")
                diff = get("/api/review/diff?project=scan-test&path=review.ts")
                self.assertEqual(diff["actors"], ["Unknown"])
                self.assertEqual(diff["hunks"][0]["removed"], ["const oldLine = true;"])
                self.assertEqual(diff["hunks"][0]["newLines"], 1)
                pending = get("/api/review?project=scan-test")["pending"]
                payload = {"project": "scan-test", "versions": {e["id"]: e["afterHash"] for e in pending}}
                request = urllib.request.Request(base + "/api/review", data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}, method="POST")
                with urllib.request.urlopen(request, timeout=20):
                    pass
                self.assertEqual(get("/api/review/diff?project=scan-test&path=review.ts")["hunks"], [])
            finally:
                server.terminate()
                server.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
