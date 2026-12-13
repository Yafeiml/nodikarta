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
import re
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
const secret=prefix=>prefix+require('node:crypto').randomBytes(32).toString('hex');
const login=secret('ncl_'),bindings=new Map(),credentials=new Map();
const items=[{projectId:'01234567-89ab-4cde-8fab-0123456789ab',name:'Demo Garden',accessMode:'readWrite'}];
if(process.argv[2]==='multi')
    items.push({projectId:'01234567-89ab-4cde-8fab-0123456789ac',name:'Second Garden',accessMode:'readOnly'});
const lines = require('node:readline').createInterface({input:process.stdin});
let requests=0, key;
const server=http.createServer(async(req,res)=>{
    requests++;
    let raw='';
    for await(const chunk of req) raw+=chunk;
    const msg=JSON.parse(raw);
    const ok=data=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data));
    const deny=()=>res.writeHead(403).end();
    const auth=req.headers.authorization;
    if(req.method!=='POST'||raw.includes(key)||raw.includes(login)) return deny();
    if(req.url==='/launcher/login'&&auth==='Bearer '+key&&raw==='{}')
        return ok({loginToken:login,items});
    if(req.url==='/launcher/projects'&&auth==='Bearer '+login&&raw==='{}') return ok({items});
    if(req.url==='/launcher/bind'&&auth==='Bearer '+login&&Object.keys(msg).length===2&&msg.bindingId) {
        const item=items.find(i=>i.projectId===msg.projectId);
        if(!item) return deny();
        const token=secret('ncm_');
        bindings.set('Bearer '+token,item);
        credentials.set(msg.bindingId,'Bearer '+token);
        return ok({token,...item});
    }
    if(req.url==='/launcher/unbind'&&auth==='Bearer '+login&&credentials.has(msg.bindingId)) {
        bindings.delete(credentials.get(msg.bindingId));
        credentials.delete(msg.bindingId);
        return ok({ok:true});
    }
    if(req.url==='/launcher/logout'&&auth==='Bearer '+login&&raw==='{}') {
        bindings.clear();
        credentials.clear();
        return ok({ok:true});
    }
    if(req.url!=='/mcp'||!bindings.has(auth)||msg.method!=='tools/call'||msg.params?.name!=='list_projects')
        return deny();
    ok({jsonrpc:'2.0',id:msg.id,result:{structuredContent:{items:[bindings.get(auth)]}}});
});
lines.on('line',line=>{
    if(key) return console.log(requests);
    key=line;
    server.listen(0,process.argv[1],()=>console.log(server.address().port));
});
lines.on('close',()=>server.close());
"""


@contextmanager
def core(host, mode="single"):
    with subprocess.Popen(["node", "-e", CORE, host, mode], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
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


def login(cli, directory, env, dialog, *args, success=True, command="login"):
    """Interact only after the corresponding prompt arrives. Never log the transcript."""
    master, terminal = pty.openpty()
    output = b""
    offset = 0
    try:
        argv = ["node", cli] if command is None else ["node", cli, command, *args]
        proc = subprocess.Popen(argv, cwd=directory, env=env,
                                stdin=terminal, stdout=terminal, stderr=terminal,
                                preexec_fn=controlling_terminal)
    finally:
        os.close(terminal)
    deadline = time.monotonic() + 10

    def read():
        nonlocal output
        assert select.select([master], [], [], max(0, deadline - time.monotonic()))[0], timeout_message
        try:
            chunk = os.read(master, 4096)
        except OSError as exc:
            if exc.errno == errno.EIO:
                return False
            raise
        output += chunk
        assert TOKEN[:16].encode() not in output, "Token leaked to terminal"
        assert not re.search(rb"nc[ml]_[0-9a-f]{64}", output, re.I), "Credential leaked to terminal"
        return bool(chunk)

    try:
        for marker, answer in dialog:
            timeout_message = f"PTY timed out waiting for {marker}"
            while marker.encode() not in output[offset:]:
                assert read(), f"Launcher exited before {marker}"
            offset = output.index(marker.encode(), offset) + len(marker.encode())
            if answer.startswith(TOKEN):
                assert not termios.tcgetattr(master)[3] & termios.ECHO, "Input echo still enabled"
            os.write(master, answer.encode())
        timeout_message = "PTY timed out waiting for exit"
        while read():
            pass
        assert proc.wait(timeout=5) == (0 if success else 1), "Unexpected launcher exit status"
        return output.decode("utf-8")
    finally:
        os.close(master)
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def check_stdio(cli, directory, env, expected=("Demo Garden", "readWrite")):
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
            assert (project["name"],project["accessMode"]) == expected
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


def check_multi(cli):
    with tempfile.TemporaryDirectory() as tmp, core("127.0.0.1","multi") as (url, _):
        root = Path(tmp).resolve()
        workspace = root / "test project"
        workspace.mkdir()
        file = root / "state" / "state.json"
        env = dict(PATH=os.environ["PATH"], LANG="C", HOME=tmp, NODICARTA_HOME=str(file.parent))
        hidden = ("connector token (hidden)",TOKEN + "\r")
        skip = ("Project number", "\r")
        login(cli, workspace, env, [hidden, skip], url)
        before = json.loads(file.read_text())
        assert len(before["grants"]) == 1 and not before["bindings"] and TOKEN not in file.read_text()
        login(cli, workspace, env, [skip], command="b")
        assert json.loads(file.read_text()) == before
        other = root / "another project"
        other.mkdir()
        login(cli, other, env, [("Project number", "0\r"), ("Project number", "1\r")], command="b")
        check_stdio(cli,other,env)
        print("PASS b skips on Enter and binds only the explicitly selected project")
        result = login(cli, workspace, env, [hidden, ("Project number","9\r"), ("Project number","2\r")], url)
        assert "Second Garden" in result and "readOnly" in result
        after = json.loads(file.read_text())
        assert len(after["grants"]) == 1 and len(after["bindings"]) == 2 and TOKEN not in file.read_text()
        check_stdio(cli,workspace,env,("Second Garden","readOnly"))
        print("PASS two-project login, Enter skips binding, explicit selection fixes the second project only")


def check_messages(cli):
    with tempfile.TemporaryDirectory() as tmp, core("127.0.0.1", "multi") as (url, count):
        workspace = Path(tmp) / "project"
        workspace.mkdir()
        file = Path(tmp) / "state" / "state.json"
        env = dict(PATH=os.environ["PATH"], LANG="en_US", LC_MESSAGES="zh_CN.UTF-8",
                   HOME=tmp, NODICARTA_HOME=str(file.parent))
        english = dict(env, LC_ALL="fr_FR.UTF-8")
        result = login(cli, workspace, env, [("输入隐藏", TOKEN + "\r"),
                                              ("项目序号", "2\r")], url, command="l")
        assert all(text in result for text in ("登录成功", "登录 ID", "读写", "只读"))
        assert all(text not in result for text in ("readOnly", "readWrite", "Signed in"))
        assert "常用命令" in login(cli, workspace, env, [], command="h")
        assert "Quick reference" in login(cli, workspace, english, [], command="h")
        assert "只读" in login(cli, workspace, env, [], command="p")
        status = login(cli, workspace, env, [], command="s")
        assert "Core 已确认项目权限" in status and "只读" in status
        assert "Verified by Core" in login(cli, workspace, english, [], command="s")
        assert "目录已解绑" in login(cli, workspace, env, [], command="u")
        before = count()
        again = login(cli, workspace, env, [], success=False, command="u")
        assert "此目录没有独立绑定" in again and "ndct s" in again and "No binding" not in again
        assert "No binding at this exact root" in login(cli, workspace, english, [], success=False, command="u")
        assert count() == before and not json.loads(file.read_text())["bindings"]
        for language, message in [(env, "当前目录未绑定项目"), (english, "Unbound workspace")]:
            status = subprocess.run(["node", cli, "s"], cwd=workspace, env=language, capture_output=True,
                                    text=True, stdin=subprocess.DEVNULL, timeout=10)
            assert status.returncode == 2 and message in status.stdout
        login(cli, workspace, english, [("Project number", "1\r")], command="b")
        assert "Directory unbound" in login(cli, workspace, english, [], command="u")
        print("PASS Linux Chinese and unsupported-locale English fallback across help, login, access, status and repeated u")


def check_menu(cli):
    with tempfile.TemporaryDirectory() as tmp, core("127.0.0.1", "multi") as (url, count):
        workspace = Path(tmp) / "menu project"
        workspace.mkdir()
        file = Path(tmp) / "state" / "state.json"
        env = dict(PATH=os.environ["PATH"], LANG="C", HOME=tmp, NODICARTA_HOME=str(file.parent))
        chinese = dict(env, LC_ALL="zh_CN.UTF-8")

        def menu(*steps, language=env, directory=workspace):
            marker = "请选择操作" if language is chinese else "Choose an action"
            dialog = [(marker, step + "\r") if isinstance(step, str) else step for step in steps]
            return login(cli, directory, language, dialog, command=None)

        # Each action must return to the menu. A failed status check must not
        # leave an error exit code when the user later exits normally.
        result = menu("99", "b", "p", "3", "5", "6", "h", "7", ("[y/N]", "\r"), "9", "0")
        assert all(s in result for s in ("Choose a listed number or letter", "No local logins",
                                         "Unbound workspace", "Quick reference", '"mcpServers"'))
        result = menu("4", "8", "", language=chinese)
        assert "本机尚未登录" in result and "常用命令" in result
        menu("l", ("Core URL", url + "\r"), ("connector token (hidden)", "\x03"))
        skill = Path(tmp) / ".agents/skills/nodicarta"
        assert count() == 0 and not file.exists() and not skill.exists()
        menu("k", ("[y/N]", "是\r"), "q", language=chinese)
        assert (skill / "SKILL.md").is_file()
        print("PASS no-argument TTY menu, invalid option, no login, help and normal exit")

        result = menu("1", ("Core URL", url + "\r"), ("connector token (hidden)", TOKEN + "\r"),
                      ("Project number to bind", "1\r"), "s", "q")
        assert "Signed in" in result and "Verified by Core" in result
        original = json.loads(file.read_text())
        assert len(original["bindings"]) == 1 and TOKEN not in file.read_text()
        check_stdio(cli, workspace, env)

        child = workspace / "drafts"
        child.mkdir()
        result = menu("u", "b", "s", "q", directory=child)
        assert "[y/N]" not in result and str(workspace) in result and "Verified by Core" in result
        result = menu("b", ("Project number to bind", "\r"), "2", ("Project number to bind", "2\r"),
                      ("[y/N]", "\r"), "u", ("[y/N]", "n\r"), "q")
        assert "Demo Garden" in result and "Second Garden" in result
        assert json.loads(file.read_text()) == original
        check_stdio(cli, workspace, env)

        result = menu("b", ("项目序号", "2\r"), ("[y/N]", "是\r"), "3", "q", language=chinese)
        assert "Core 已确认项目权限" in result and "只读" in result
        switched = json.loads(file.read_text())
        assert len(switched["bindings"]) == 1 and switched["bindings"] != original["bindings"]
        check_stdio(cli, workspace, env, ("Second Garden", "readOnly"))
        print("PASS menu hidden login, skipped and declined changes, confirmed switch and scoped MCP")

        menu("6", ("Login number", "1\r"), ("[y/N]", "\r"), "q")
        assert json.loads(file.read_text()) == switched
        result = menu("5", ("[y/N]", "y\r"), "s", "0")
        assert "Directory unbound" in result and "Unbound workspace" in result
        unbound = json.loads(file.read_text())
        assert not unbound["bindings"] and len(unbound["grants"]) == 1
        result = menu("o", ("登录序号", "1\r"), ("[y/N]", "是\r"), "p", "q", language=chinese)
        assert "本机尚未登录" in result and not json.loads(file.read_text())["grants"]
        print("PASS menu unbind keeps the login, logout requires separate confirmation")

        with core("127.0.0.1") as (single, _):
            menu("l", ("Core 地址", single + "\r"), ("输入隐藏", TOKEN + "\r"), ("[Y/n]", "否\r"),
                 "2", ("项目序号", "\r"), "q", language=chinese)
            assert not json.loads(file.read_text())["bindings"]
            menu("b", ("Project number to bind", "1\r"), "")
            check_stdio(cli, workspace, env)
            print("PASS Chinese menu login and explicit selection for a single authorized project")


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
    check_multi(options.cli.resolve(strict=True))
    check_messages(options.cli.resolve(strict=True))
    check_menu(options.cli.resolve(strict=True))
    if options.lan:
        check(options.cli.resolve(strict=True), LAN)
