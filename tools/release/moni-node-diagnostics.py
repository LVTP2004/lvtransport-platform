"""Collect bounded MONI node and Ollama evidence without giving models tools."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import shlex
import subprocess
import time

CURL = ("/usr/bin/curl", "-q", "-fsS", "--max-time", "55", "--max-filesize",
        "65536", "--noproxy", "*", "-H", "Content-Type: application/json",
        "--data-binary", "@-")
SSH = ("/usr/bin/ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=4",
       "-o", "StrictHostKeyChecking=yes", "-o", "ClearAllForwardings=yes",
       "-o", "ForwardAgent=no", "-o", "ForwardX11=no")
REMOTE_COMMAND = shlex.join((*CURL, "http://127.0.0.1:11434/api/chat"))
LOCAL_URL = "http://100.80.158.108:11434/api/chat"
VPS = "ubuntu@51.222.107.59"
STATE = Path.home() / ".local/state/moni-lvtp-supervisor/state.json"
NODE_ROUTES = {
    "aspire": ("aspire-ethernet", "192.168.1.46", "100.71.225.29"),
    "viviana": ("viviana-ethernet", "192.168.1.47", "100.102.11.128"),
}
SSH_CONNECT_FAILURE = re.compile(
    r"(?m)^ssh: connect to host \S+ port \d+: "
    r"(?:Connection timed out|Connection refused|Network is unreachable|No route to host)$"
)


def probe(command, model, staging_ok, *, fallback=None):
    start = datetime.now(timezone.utc).isoformat()
    payload = {
        "model": model, "stream": False, "think": False, "keep_alive": 0,
        "format": {"type": "object", "properties": {
            "status": {"type": "string", "enum": ["HEALTHY", "CHECK"]},
        }, "required": ["status"], "additionalProperties": False},
        "options": {"num_ctx": 1024, "num_predict": 32, "temperature": 0},
        "messages": [{"role": "user", "content": (
            f"The MONI supervisor reports staging healthy = {str(staging_ok).lower()}. "
            "Return JSON with status HEALTHY if true, or CHECK otherwise."
        )}],
    }
    state = "unavailable"
    transport = "ethernet" if fallback else None
    began = time.monotonic()
    try:
        result = subprocess.run(command, input=json.dumps(payload), text=True, capture_output=True,
                                check=False, timeout=62)
        if fallback and result.returncode == 255 and SSH_CONNECT_FAILURE.search(result.stderr):
            transport = "tailscale"
            result = subprocess.run(fallback, input=json.dumps(payload), text=True,
                                    capture_output=True, check=False, timeout=62)
        if result.returncode == 0:
            body = json.loads(result.stdout)
            reply = body.get("message", {})
            expected = "HEALTHY" if staging_ok else "CHECK"
            state = "unexpected-reply"
            state = "verified" if (
                body.get("model") == model and body.get("done") is True
                and not reply.get("tool_calls") and json.loads(reply.get("content", "")) == {"status": expected}
            ) else "unexpected-reply"
    except (OSError, subprocess.TimeoutExpired, ValueError, TypeError, AttributeError):
        pass
    evidence = {"model": model, "state": state, "started": start,
                "seconds": round(time.monotonic() - began, 3)}
    if transport:
        evidence["transport"] = transport
    return evidence


def probe_node(node, staging_ok):
    host, known_host, tailscale = NODE_ROUTES[node]
    return probe(
        (*SSH, host, REMOTE_COMMAND), "qwen3:0.6b", staging_ok,
        fallback=(*SSH, "-o", "HostName=" + tailscale, "-o", "HostKeyAlias=" + known_host,
                  host, REMOTE_COMMAND),
    )


def main():
    snapshot = json.loads(STATE.read_text())
    checked = datetime.fromisoformat(snapshot["checked"])
    if not 0 <= (datetime.now(timezone.utc) - checked).total_seconds() < 120:
        raise SystemExit("MONI supervisor evidence is stale")
    staging_ok = snapshot["checks"]["staging"]["ok"] is True
    devices = snapshot["devices"]

    def local_models():
        return [probe((*CURL, LOCAL_URL), model, staging_ok)
                for model in ("qwen3:0.6b", "gemma4:12b")]

    with ThreadPoolExecutor(max_workers=5) as pool:
        local = pool.submit(local_models)
        remote = {node: pool.submit(probe_node, node, staging_ok) for node in NODE_ROUTES}
        remote["vps"] = pool.submit(probe, (*SSH, VPS, REMOTE_COMMAND), "qwen3:1.7b", staging_ok)
        galaxy = None
        if devices.get("galaxy") == "staging accesible":
            galaxy = pool.submit(probe, (*CURL, "http://127.0.0.1:11437/api/chat"),
                                 "leonidas-qwen3:0.6b", staging_ok)
        nodes = {node: {"ollama": [future.result()]} for node, future in remote.items()}
        nodes["minisforum"] = {"ollama": local.result()}
        nodes["galaxy"] = {"device": devices.get("galaxy"), "ollama": [galaxy.result()] if galaxy else []}
        nodes["fossibot"] = {"device": devices.get("fossibot")}
    print(json.dumps({"supervisor_checked": snapshot["checked"], "staging_ok": staging_ok,
                      "nodes": nodes}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
