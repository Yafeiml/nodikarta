"""Linux PTY smoke test for the source or an installed launcher, using synthetic credentials.

python3 tests/launcher-login-pty.py [path/to/cli.cjs]
For the LAN flow, add --lan inside a fresh network namespace with only lo:
  unshare -n sh -ec 'ip link set lo up; ip addr add 192.168.50.10/32 dev lo; python3 tests/launcher-login-pty.py --lan'
"""

import argparse
import errno
import fcntl
import json
import os
import pty
import secrets
import select
import socket
import subprocess
import tempfile
import termios
import time
from contextlib import contextmanager
from pathlib import Path


LAN = "192.168.50.10"
TOKEN = "ncm_" + secrets.token_hex(32)
CORE = r"""
const http = require('node:http');
const lines = require('node:readline').createInterface({input:process.stdin});
let requests=0, key;
const server=http.createServer(async(req,res)=>{
    requests++;
    let raw='';
    for await(const chunk of req) raw+=chunk;
    const msg=JSON.parse(raw);
    if(req.method!=='POST'||req.url!=='/mcp'||req.headers.authorization!=='Bearer '+key||
       msg.method!=='tools/call'||msg.params?.name!=='list_projects'||raw.includes(key))
        return res.writeHead(403).end();
    const items=[{projectId:'01234567-89ab-4cde-8fab-0123456789ab',name:'Demo Garden',accessMode:'readWrite'}];
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{structuredContent:{items}}}));
});
lines.on('line',line=>{
    if(key) return console.log(requests);
    key=line;
    server.listen(0,process.argv[1],()=>console.log(server.address().port));
});
lines.on('close',()=>server.close());
"""


@contextmanager
def core(host):
    with subprocess.Popen(["node", "-e", CORE, host], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True) as proc:
        def exchange(value):
            proc.stdin.write(value + "\n")
            proc.stdin.flush()
            assert select.select([proc.stdout], [], [], 5)[0], "Mock Core timed out"
            return int(proc.stdout.readline())

        try:
            port = exchange(TOKEN)
            yield f"http://{host}:{port}", lambda: exchange("count")
        finally:
            proc.kill()


def controlling_terminal():
    os.setsid()
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)


def login(cli, directory, env, dialog, *args, success=True):
    """Interact only after the corresponding prompt arrives. Never log the transcript."""
    master, terminal = pty.openpty()
    output = b""
    offset = 0
    try:
        proc = subprocess.Popen(["node", cli, "login", *args], cwd=directory, env=env,
                                stdin=terminal, stdout=terminal, stderr=terminal,
                                preexec_fn=controlling_terminal)
    finally:
        os.close(terminal)
    deadline = time.monotonic() + 10

    def read():
        nonlocal output
        assert select.select([master], [], [], max(0, deadline - time.monotonic()))[0], "PTY timed out"
        try:
            chunk = os.read(master, 4096)
        except OSError as exc:
            if exc.errno == errno.EIO:
                return False
            raise
        output += chunk
        assert TOKEN[:16].encode() not in output, "Token leaked to terminal"
        return bool(chunk)

    try:
        for marker, answer in dialog:
            while marker.encode() not in output[offset:]:
                assert read(), f"Launcher exited before {marker}"
            offset = output.index(marker.encode(), offset) + len(marker.encode())
            if answer.startswith(TOKEN):
                assert not termios.tcgetattr(master)[3] & termios.ECHO, "Input echo still enabled"
            os.write(master, answer.encode())
        while read():
            pass
        assert (proc.wait(timeout=5) == 0) == success, "Unexpected login exit status"
        return output.decode("utf-8")
    finally:
        os.close(master)
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def check_stdio(cli, directory, env):
    with subprocess.Popen(["node", cli, "mcp"], cwd=directory, env=env, text=True,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
        def send(**message):
            proc.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
            proc.stdin.flush()

        def reply(expected):
            assert select.select([proc.stdout], [], [], 8)[0], "MCP request timed out"
            line = proc.stdout.readline()
            assert TOKEN not in line, "MCP exposed a credential"
            data = json.loads(line)
            assert data["id"] == expected and "error" not in data
            return data["result"]

        try:
            send(id=1, method="initialize", params={"protocolVersion": "2025-06-18", "capabilities": {},
                                                    "clientInfo": {"name": "login-smoke", "version": "1"}})
            assert "tools" in reply(1)["capabilities"]
            send(method="notifications/initialized")
            send(id=2, method="tools/call", params={"name": "list_projects", "arguments": {}})
            project, = reply(2)["structuredContent"]["items"]
            assert project["name"] == "Demo Garden" and project["accessMode"] == "readWrite"
            proc.stdin.close()
            assert proc.wait(timeout=5) == 0 and TOKEN not in proc.stderr.read()
        finally:
            if proc.poll() is None:
                proc.kill()


def check(cli, host):
    with tempfile.TemporaryDirectory() as tmp, core(host) as (url, count):
        root = Path(tmp).resolve()
        workspace = root / "test project"
        workspace.mkdir()
        file = root / "state" / "state.json"
        env = dict(PATH=os.environ["PATH"], LANG="C", HOME=tmp, NODICARTA_HOME=str(file.parent))
        ask = ("Core URL", url + "\r")
        hidden = "connector token (hidden)"
        approve = [("[y/N]", "y\r")] if host == LAN else []
        if host == LAN:
            for answer in ("\r", "n\r"):
                result = login(cli, workspace, env, [("[y/N]", answer)], url, success=False)
                assert hidden not in result and url in result
            pipe = subprocess.run(["node", cli, "login", url, "--token-stdin"], cwd=workspace, env=env,
                                  input=TOKEN + "\n", capture_output=True, text=True, timeout=10)
            assert pipe.returncode != 0 and TOKEN not in pipe.stdout + pipe.stderr
            assert count() == 0 and not file.exists()
            print("PASS LAN warning identifies destination, Enter, n and pipe decline before any request")
        login(cli, workspace, env, [ask, *approve, (hidden, "\x03")], success=False)
        assert count() == 0 and not file.exists()
        result = login(cli, workspace, env, [ask, *approve, (hidden, TOKEN + "\r"), ("[Y/n]", "n\r")])
        assert all(label in result for label in ("Signed in", "Demo Garden", "readWrite"))
        state = json.loads(file.read_text())
        assert len(state["grants"]) == 1 and not state["bindings"]
        login(cli, workspace, env, [*approve, (hidden, TOKEN + "\r"), ("[Y/n]", "\r")], url + "/mcp")
        state = json.loads(file.read_text())
        assert len(state["grants"]) == len(state["bindings"]) == 1
        assert state["bindings"][0]["root"] == str(workspace)
        if host == LAN:
            with core(host) as (other, requests):
                dialog = [("Core 地址", other + "\r"), ("[y/N]", "是\r"),
                          ("输入隐藏", TOKEN + "\r"), ("[Y/n]", "是\r")]
                result = login(cli, workspace, dict(env, LANG="zh_CN.UTF-8"), dialog, "--replace", success=False)
                assert all(part in result for part in ("明文", other, "登录成功", "读写", "未更改目录绑定"))
                after = json.loads(file.read_text())
                assert requests() > 0 and len(after["grants"]) == 2
                assert after["bindings"] == state["bindings"]
                print("PASS Chinese prompts, explicit trust and login --replace preserves the other binding")
        before = count()
        status = subprocess.run(["node", cli, "status"], cwd=workspace, env=env,
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=10)
        assert status.returncode == 0 and "Verified by Core" in status.stdout and count() > before
        assert TOKEN not in status.stdout + status.stderr
        before = count()
        check_stdio(cli, workspace, env)
        assert count() > before
        print(f"PASS {host} cancellation, hidden token, login only, default bind, status and stdio list_projects")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cli", type=Path, nargs="?", default=Path(__file__).resolve().parents[1] / "launcher/cli.cjs")
    parser.add_argument("--lan", action="store_true", help="Also exercise RFC 1918 in a loopback-only namespace")
    options = parser.parse_args()
    if not __debug__:
        parser.error("Enable Python assertions for this test")
    if options.lan and [name for _, name in socket.if_nameindex()] != ["lo"]:
        parser.error("--lan requires an isolated loopback-only network namespace")
    check(options.cli.resolve(strict=True), "127.0.0.1")
    if options.lan:
        check(options.cli.resolve(strict=True), LAN)
