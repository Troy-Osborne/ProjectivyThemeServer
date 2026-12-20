"""Windows/Linux offline editor launcher; no optional test dependencies required."""
import argparse
import threading
import webbrowser
from http.server import HTTPServer

from serve_editor import EditorHandler


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--no-browser", action="store_true")
    args = p.parse_args()
    with HTTPServer(("127.0.0.1", args.port), EditorHandler) as server:
        url = f"http://127.0.0.1:{server.server_port}/"
        print("Projectivy Studio (offline):", url, flush=True)
        print("No TV, Termux or Internet needed. Close this window to stop.", flush=True)
        if not args.no_browser:
            threading.Thread(target=webbrowser.open, args=(url,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
