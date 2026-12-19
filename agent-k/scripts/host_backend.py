"""Run this PC as the Agent K host using the existing public tunnel."""
from __future__ import annotations

import argparse
import base64
import ctypes
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / ".agent_k_runtime" / "host"
STATE = RUNTIME / "state.json"
STOP = RUNTIME / "stop.request"
DISABLED = RUNTIME / "disabled"
TUNNEL_ID = "<YOUR_TUNNEL_UUID>"
PUBLIC_URL = "https://agent-k-v2.example.com"


def environment() -> dict[str, str]:
    env = dict(os.environ)
    for raw in (ROOT / ".env").read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        env[name.strip()] = value.strip().strip('"')
    env["PYTHONPATH"] = str(ROOT / "src")
    env.setdefault("AGENT_K_PROVIDER_CONFIG", str(ROOT / "config/providers.local.json"))
    env["PYTHONUNBUFFERED"] = "1"
    return env


def process_info(pid: int) -> tuple[bool, int]:
    if not pid:
        return False, 0
    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.restype = ctypes.c_void_p
    handle = kernel.OpenProcess(0x1000, False, pid)
    if not handle:
        return False, 0
    try:
        code = ctypes.c_ulong()
        times = [ctypes.c_ulonglong() for _ in range(4)]
        kernel.GetProcessTimes(ctypes.c_void_p(handle), *(ctypes.byref(item) for item in times))
        running = bool(kernel.GetExitCodeProcess(ctypes.c_void_p(handle), ctypes.byref(code))) and code.value == 259
        return running, times[0].value
    finally:
        kernel.CloseHandle(ctypes.c_void_p(handle))


def alive(pid: int, birth: int | None = None) -> bool:
    running, actual_birth = process_info(pid)
    return running and (birth is None or actual_birth == birth)


def health(url: str) -> bool:
    try:
        with urllib.request.urlopen(url + "/health", timeout=3) as response:
            return response.status == 200 and json.load(response).get("service") == "agent-k"
    except Exception:
        return False


def state() -> dict:
    try:
        return json.loads(STATE.read_text())
    except (OSError, ValueError):
        return {}


def stop_tree(pid: int, birth: int | None) -> None:
    if alive(pid, birth):
        # The Windows venv launcher has a second python.exe child. Terminating
        # only the launcher leaves the actual API listening on its port.
        subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"],
                       capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)


def detached_host() -> int:
    # Shell launch keeps hosting independent from the originating terminal.
    # A subprocess with DETACHED_PROCESS alone can retain its Windows job.
    literal = lambda value: "'" + value.replace("'", "''") + "'"
    script = (
        "$ErrorActionPreference='Stop'; "
        "$process=Start-Process -FilePath " + literal(sys.executable) +
        " -ArgumentList " + literal(subprocess.list2cmdline([str(Path(__file__).resolve()), "run"])) +
        " -WorkingDirectory " + literal(str(ROOT)) +
        " -WindowStyle Hidden -PassThru; $process.Id"
    )
    encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-EncodedCommand", encoded],
        capture_output=True, text=True, creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if result.returncode:
        raise RuntimeError("Could not start the independent host process: " + result.stderr[-500:])
    return int(result.stdout.strip())


def status() -> dict:
    saved = state()
    return {
        "host_running": alive(saved.get("pid", 0), saved.get("birth")),
        "backend_running": alive(saved.get("backend_pid", 0), saved.get("backend_birth")),
        "tunnel_running": alive(saved.get("tunnel_pid", 0), saved.get("tunnel_birth")),
        "local_healthy": health(saved.get("local_url", "http://127.0.0.1:8011")),
        "automatic_start_enabled": not DISABLED.exists(),
        "public_url": PUBLIC_URL,
        "logs": str(RUNTIME),
    }


def run() -> int:
    import msvcrt

    RUNTIME.mkdir(parents=True, exist_ok=True)
    # Windows releases this lock on process exit, including an unexpected exit.
    lock = (RUNTIME / "host.lock").open("a+b")
    lock.seek(0)
    lock.write(b"0")
    lock.flush()
    lock.seek(0)
    try:
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        return 0
    STOP.unlink(missing_ok=True)
    env = environment()
    for name in ("SUPABASE_SERVICE_ROLE_KEY", "GEMINI_API_KEY", "AGENT_K_API_KEY"):
        if not env.get(name):
            raise RuntimeError(f"{name} is required for the shared app backend")
    port = int(env.get("AGENT_K_PORT", "8011"))
    local_url = f"http://127.0.0.1:{port}"
    if health(local_url):
        raise RuntimeError("Another Agent K backend is already running; stop it before using the host launcher")
    cloudflared = shutil.which("cloudflared")
    credentials = Path.home() / ".cloudflared" / f"{TUNNEL_ID}.json"
    if not cloudflared or not credentials.is_file():
        raise RuntimeError("cloudflared and the existing agent-k tunnel credentials are required")
    config = RUNTIME / "tunnel.yml"
    config.write_text(
        f"tunnel: {TUNNEL_ID}\ncredentials-file: {json.dumps(str(credentials))}\n"
        f"ingress:\n  - hostname: agent-k-v2.example.com\n    service: {local_url}\n"
        f"  - hostname: agent-k-v2-pc.example.com\n    service: {local_url}\n"
        "  - hostname: agent-k.example.com\n    service: http://127.0.0.1:8000\n"
        "  - service: http_status:404\n", encoding="utf-8"
    )
    children: dict[str, subprocess.Popen] = {}
    handles = []
    metadata = {"pid": os.getpid(), "birth": process_info(os.getpid())[1], "local_url": local_url, "public_url": PUBLIC_URL}

    def launch(name: str, command: list[str]) -> None:
        output = (RUNTIME / f"{name}.log").open("a", encoding="utf-8")
        handles.append(output)
        children[name] = subprocess.Popen(
            command, cwd=ROOT, env=env, stdout=output, stderr=subprocess.STDOUT,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        metadata[f"{name}_pid"] = children[name].pid
        metadata[f"{name}_birth"] = process_info(children[name].pid)[1]
        temporary = STATE.with_suffix(".tmp")
        temporary.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
        temporary.replace(STATE)

    api_command = [sys.executable, "-m", "agent_k_api.server"]
    tunnel_command = [cloudflared, "tunnel", "--config", str(config), "--no-autoupdate", "run", TUNNEL_ID]
    try:
        launch("backend", api_command)
        for _ in range(40):
            if children["backend"].poll() is not None:
                raise RuntimeError("Backend startup failed; see backend.log")
            if health(local_url):
                break
            if STOP.exists():
                return 0
            time.sleep(1)
        else:
            raise RuntimeError("Backend health check timed out; see backend.log")
        launch("tunnel", tunnel_command)
        # Prevent automatic system sleep only while hosting. Display sleep is allowed.
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)
        restarts = {"backend": 0, "tunnel": 0}
        while not STOP.exists():
            for name, command in (("backend", api_command), ("tunnel", tunnel_command)):
                if children[name].poll() is not None:
                    restarts[name] += 1
                    if restarts[name] > 5:
                        raise RuntimeError(f"{name} stopped repeatedly; see its log")
                    launch(name, command)
            time.sleep(3)
    finally:
        for process in reversed(list(children.values())):
            if process.poll() is None:
                stop_tree(process.pid, process_info(process.pid)[1])
                process.wait(timeout=10)
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
        for output in handles:
            output.close()
        lock.close()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("start", "auto-start", "stop", "status", "run"))
    action = parser.parse_args().action
    RUNTIME.mkdir(parents=True, exist_ok=True)
    if action == "run":
        return run()
    if action == "auto-start" and DISABLED.exists():
        return 0
    if action == "start":
        DISABLED.unlink(missing_ok=True)
    if action == "stop":
        DISABLED.write_text("Hosting manually stopped; run start to enable again.\n", encoding="utf-8")
    saved = state()
    host_alive = alive(saved.get("pid", 0), saved.get("birth"))
    if action in {"stop", "start", "auto-start"} and not host_alive:
        for name in ("tunnel", "backend"):
            stop_tree(saved.get(f"{name}_pid", 0), saved.get(f"{name}_birth"))
    if action in {"start", "auto-start"} and not host_alive:
        process_id = detached_host()
        for _ in range(45):
            if not alive(process_id):
                print("Host startup failed. See " + str(RUNTIME / "host.log"))
                return 1
            current = status()
            if current["local_healthy"] and current["tunnel_running"]:
                break
            time.sleep(1)
        else:
            print("Host startup timed out. See " + str(RUNTIME / "host.log"))
            return 1
    if action == "stop" and alive(saved.get("pid", 0), saved.get("birth")):
        STOP.write_text("stop", encoding="utf-8")
        for _ in range(25):
            if not alive(saved.get("pid", 0), saved.get("birth")):
                break
            time.sleep(1)
        else:
            print("Host has not stopped yet. Check " + str(RUNTIME / "host.log"))
            return 1
    print(json.dumps(status(), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
