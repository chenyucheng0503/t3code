#!/bin/sh
set -eu
/usr/bin/xcode-select -p >/dev/null 2>&1 || { echo "System Python requires installed Command Line Tools" >&2; exit 1; }
exec /usr/bin/python3 -I - "$0" "$@" <<'PY'
import ctypes
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from contextlib import contextmanager

TARGET = Path("/Applications/T3 Code (Custom).app")
HOME = Path.home()
ROOT = HOME / "Library/Application Support/T3 Code (Custom)/staged-update"
TRANSACTIONS = ROOT / "transactions"
READY = ROOT / "ready.json"
INTENT = ROOT / "relaunch.intent"
HELPER = ROOT / "staged-update-helper.sh"
TEAM = "34D44P7XMM"
BUNDLE = "com.t3tools.t3code"
CERT = "29cfe92b2908918bbd4d9116a40be7d0fa81533c3b0ff0aabae0f94d05549dab"
REQUIREMENT = f'=anchor apple generic and identifier "{BUNDLE}" and certificate leaf[subject.OU] = "{TEAM}"'
os.umask(0o077)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def trusted(path, directory=False):
    info = path.lstat()
    kind = stat.S_ISDIR if directory else stat.S_ISREG
    require(kind(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o022,
            f"Untrusted path: {path}")


def setup():
    require(HOME.resolve() == HOME, "Unexpected home symlink")
    trusted(HOME, True)
    path = HOME
    for part in TRANSACTIONS.relative_to(HOME).parts:
        path /= part
        path.mkdir(mode=0o700, exist_ok=True)
        trusted(path, True)
    require(stat.S_IMODE(ROOT.stat().st_mode) == 0o700, "Staging root must be mode 0700")


@contextmanager
def locked():
    with os.fdopen(os.open(ROOT / "apply.lock", os.O_NOFOLLOW | os.O_CREAT | os.O_RDWR, 0o600), "r+") as lock:
        trusted(ROOT / "apply.lock")
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def publish(path, data):
    with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as output:
        output.write(data)
        output.flush()
        os.fsync(output.fileno())
    os.replace(output.name, path)


def read(path):
    try:
        trusted(path)
        return json.loads(path.read_text())
    except FileNotFoundError:
        return None


def version(value):
    n = r"(0|[1-9][0-9]*)"
    match = re.fullmatch(rf"{n}\.{n}\.{n}-custom\.{n}", value)
    require(match, f"Invalid custom version: {value}")
    return tuple(map(int, match.groups()))


def bundle_version(path):
    require(not path.is_symlink() and path.resolve() == path, f"Unexpected bundle path: {path}")
    info_path = path / "Contents/Info.plist"
    require(info_path.resolve() == info_path, "Unexpected Info.plist symlink")
    with info_path.open("rb") as info:
        plist = plistlib.load(info)
    require(plist["CFBundleIdentifier"] == BUNDLE, "Unexpected bundle identifier")
    value = plist["CFBundleShortVersionString"]
    version(value)
    return value


def verify(path):
    value = bundle_version(path)
    subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", "-R", REQUIREMENT, path], check=True)
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        prefix = str(Path(tmp) / "cert")
        meta = subprocess.check_output(["/usr/bin/codesign", "-d", "--verbose=4", "--extract-certificates=" + prefix, path], stderr=subprocess.STDOUT)
        require(hashlib.sha256(Path(prefix + "0").read_bytes()).hexdigest() == CERT, "Unexpected signing certificate")
    cdhash = re.search(rb"^CDHash=([0-9a-f]{40})$", meta, re.M)
    require(cdhash and f"TeamIdentifier={TEAM}".encode() in meta.splitlines(), "Unexpected signature")
    return value, cdhash[1].decode()


def manifest():
    m = read(READY)
    if m is None:
        return None
    tx = m["transactionId"]
    require(isinstance(tx, str) and str(uuid.UUID(tx)) == tx, "Invalid transaction ID")
    staged = TRANSACTIONS / tx / TARGET.name
    require(m["schemaVersion"] == 1 and m["teamId"] == TEAM and m["bundleId"] == BUNDLE
            and m["stagedAppPath"] == str(staged) and m["targetAppPath"] == str(TARGET)
            and re.fullmatch("[0-9a-f]{40}", m["cdhash"]), "Invalid staged manifest")
    datetime.datetime.fromisoformat(m["createdAt"])
    version(m["version"])
    if m["sourceVersion"] is not None:
        version(m["sourceVersion"])
    trusted(staged.parent, True)
    if not (staged.parent / "exchange.json").exists() and (staged.exists() or staged.is_symlink()):
        trusted(staged, True)
    return m


def remove(m):
    READY.unlink()
    INTENT.unlink(missing_ok=True)
    shutil.rmtree(TRANSACTIONS / m["transactionId"])


def installed():
    if TARGET.is_symlink() or TARGET.exists():
        return bundle_version(TARGET)
    return None


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


# Mirror the strict ManagedPolicyDocument decoder used by DesktopManagedPolicy.
def check_document(policy):
    def valid(ok):
        require(ok, "Invalid managed update policy")

    def obj(value, required="", optional=""):
        keys = set(required.split())
        valid(isinstance(value, dict) and keys <= value.keys() <= keys | set(optional.split()))

    def string(value):
        valid(isinstance(value, str) and value.strip())
        return value.strip()

    def driver(value):
        valid(re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,63}", string(value)))

    obj(policy, "schemaVersion organization", "supportUrl settings limits")
    valid(type(policy["schemaVersion"]) in (int, float) and policy["schemaVersion"] == 1)
    string(policy["organization"])
    if "supportUrl" in policy:
        string(policy["supportUrl"])
    settings = policy.get("settings", {})
    valid(isinstance(settings, dict))
    for setting in settings.values():
        obj(setting, "locked value")
        valid(type(setting["locked"]) is bool)
    limits = policy.get("limits", {})
    flags = "connect webhookTasks telemetry browserCookieImport previewTunnel worktreeLayoutCommands"
    obj(limits, optional="maxRuntimeMode clients providers updates " + flags)
    for flag in flags.split():
        if flag in limits:
            valid(type(limits[flag]) is bool)
    if "maxRuntimeMode" in limits:
        valid(limits["maxRuntimeMode"] in ("approval-required", "auto-accept-edits", "auto", "full-access"))
    if "clients" in limits:
        clients = limits["clients"]
        valid(isinstance(clients, list) and clients and all(c in ("desktop", "local-browser", "remote") for c in clients))
    providers = limits.get("providers", {})
    obj(providers, optional="allowedDrivers instances")
    if "allowedDrivers" in providers:
        drivers = providers["allowedDrivers"]
        valid(isinstance(drivers, list) and drivers)
        for name in drivers:
            driver(name)
    instances = providers.get("instances", {})
    valid(isinstance(instances, dict))
    for name, instance in instances.items():
        driver(name)
        obj(instance, "locked", "environment binaryPath launchArgs")
        valid(type(instance["locked"]) is bool)
        for field in ("binaryPath", "launchArgs"):
            if field in instance:
                string(instance[field])
        environment = instance.get("environment", [])
        valid(isinstance(environment, list))
        for variable in environment:
            obj(variable, "name value")
            valid(re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}", string(variable["name"])))
            valid(isinstance(variable["value"], str))
    if "updates" in limits:
        updates = limits["updates"]
        obj(updates, "mode", "feedUrl allowNightly")
        valid("allowNightly" not in updates or type(updates["allowNightly"]) is bool)
        require(updates["mode"] == "auto" and "feedUrl" not in updates,
                "Local installation disabled by managed update policy")


def profile_settings(value):
    def strip_metadata(data):
        return {k: v for k, v in data.items() if not k.startswith(("Payload", "_"))} if isinstance(data, dict) else data
    value = strip_metadata(value)
    if isinstance(value, dict) and set(value) == {"Forced"}:
        [entry] = value["Forced"]
        require(set(entry) == {"mcx_preference_settings"}, "Invalid managed profile wrapper")
        value = strip_metadata(entry["mcx_preference_settings"])
    return value


def check_policy():
    policies = []
    for path in (Path("/Library/Application Support/T3Code/policy.json"),
                 Path("/Library/Managed Preferences/com.t3tools.t3code.plist")):
        try:
            with path.open("rb") as stream:
                if path.suffix == ".plist":
                    raw = subprocess.check_output(["/usr/bin/plutil", "-convert", "json", "-o", "-", path])
                    policy = profile_settings(json.loads(raw))
                else:
                    policy = json.loads(stream.read().decode("utf-8"), parse_constant=lambda token: require(False, "Invalid JSON"))
        except FileNotFoundError:
            continue
        policies.append(policy)
    require(len(policies) < 2, "Conflicting managed policies")
    for policy in policies:
        check_document(policy)


def stage(source, signer, previous):
    check_policy()
    current = installed()
    value = bundle_version(source)
    for floor in (current, previous and previous["version"]):
        require(not floor or version(value) > version(floor), f"Candidate {value} must exceed {floor}")
    tx = str(uuid.uuid4())
    directory = TRANSACTIONS / tx
    directory.mkdir()
    staged = directory / TARGET.name
    try:
        subprocess.run(["/usr/bin/ditto", "--noqtn", source, staged], check=True)
        staged.chmod(stat.S_IMODE(staged.stat().st_mode) & ~0o022)
        trusted(staged, True)
        subprocess.run([signer, "--verify-only", staged], check=True)
        actual, cdhash = verify(staged)
        require(actual == value, "Source changed during copy")
        publish(HELPER, Path(sys.argv[1]).read_bytes())
        m = dict(schemaVersion=1, transactionId=tx, targetAppPath=str(TARGET), stagedAppPath=str(staged),
                 version=value, sourceVersion=current, teamId=TEAM, bundleId=BUNDLE, cdhash=cdhash, createdAt=now())
        publish(READY, json.dumps(m).encode())
    except Exception:
        shutil.rmtree(directory)
        raise
    if previous:
        shutil.rmtree(TRANSACTIONS / previous["transactionId"])
    INTENT.unlink(missing_ok=True)
    print(tx)


last_pid = None
libproc = ctypes.CDLL("/usr/lib/libproc.dylib")


def running():
    global last_pid
    path_prefix = os.fsencode(TARGET / "Contents") + b"/"
    prefix = (path_prefix, b"/System/Volumes/Data" + path_prefix)
    path = ctypes.create_string_buffer(4096)
    if last_pid and libproc.proc_pidpath(last_pid, path, len(path)) > 0 and path.value.startswith(prefix):
        return True
    # argv[0] (including ps comm) can be rewritten by a Node process.
    processes = subprocess.check_output(["/bin/ps", "-axww", "-o", "pid=,comm="]).splitlines()
    require(processes, "Empty process inventory")
    for row in processes:
        fields = row.split(None, 1)
        pid = int(fields[0])
        if libproc.proc_pidpath(pid, path, len(path)) > 0:
            if path.value.startswith(prefix):
                last_pid = pid
                return True
        elif len(fields) == 2 and fields[1].startswith(prefix):
            return True
    return False


def swap(a, b):
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renamex_np(os.fsencode(a), os.fsencode(b), 2):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


def identity(path):
    try:
        info = path.lstat()
        return [info.st_dev, info.st_ino]
    except FileNotFoundError:
        return None


def exchange_paths(m):
    staged = Path(m["stagedAppPath"])
    scratch = TARGET.parent / (".t3-update-" + m["transactionId"])
    cross = staged.parent.stat().st_dev != TARGET.parent.stat().st_dev
    return staged.parent / "exchange.json", scratch / TARGET.name if cross else staged


def recover(m, relaunch=False):
    if not m:
        return None
    marker, replacement = exchange_paths(m)
    record = read(marker)
    if record is None:
        return m
    target_id, staged_id = identity(TARGET), identity(replacement)
    # Older helpers recorded just the replacement inode on the target filesystem.
    candidate = record.get("staged", [TARGET.parent.stat().st_dev, record.get("inode")])
    if staged_id == candidate:
        require(target_id == record["target"] if "target" in record else bool(target_id) == record["existed"],
                "Exchange target changed")
        trusted(replacement, True)
        marker.unlink()
        if replacement != Path(m["stagedAppPath"]):
            shutil.rmtree(replacement.parent)
        return m
    require(target_id == candidate and (staged_id == record["target"] if "target" in record
            else bool(staged_id) == record["existed"]), "Exchange identities changed")
    finish_exchange(m, replacement, staged_id is not None, relaunch)
    return None


def apply(m, relaunch):
    check_policy()
    staged = Path(m["stagedAppPath"])
    marker, replacement = exchange_paths(m)
    if replacement != staged:
        replacement.parent.mkdir(mode=0o700, exist_ok=True)
        trusted(replacement.parent, True)
        if replacement.exists():
            shutil.rmtree(replacement)
        subprocess.run(["/usr/bin/ditto", "--noqtn", staged, replacement], check=True)
    require(verify(replacement) == (m["version"], m["cdhash"]), "Exchange signature or version mismatch")
    if running():
        return False
    target_id = identity(TARGET)
    publish(marker, json.dumps(dict(target=target_id, staged=identity(replacement))).encode())
    if target_id is not None:
        swap(replacement, TARGET)
    else:
        os.rename(replacement, TARGET)
    finish_exchange(m, replacement, target_id is not None, relaunch)
    print("Installed", m["version"])
    return True


def finish_exchange(m, replacement, existed, relaunch):
    expected = m["version"], m["cdhash"]
    marker = Path(m["stagedAppPath"]).parent / "exchange.json"
    try:
        check_policy()
        require(verify(TARGET) == expected, "Installed signature or version mismatch")
    except Exception:
        if not running():
            if existed:
                swap(replacement, TARGET)
            else:
                os.rename(TARGET, replacement)
            marker.unlink()
            if replacement != Path(m["stagedAppPath"]):
                shutil.rmtree(replacement.parent)
        raise
    intent = read(INTENT) or {}
    reopen = relaunch or (intent.get("transactionId") == m["transactionId"] and intent.get("relaunch") is True)
    remove(m)
    if replacement != Path(m["stagedAppPath"]):
        shutil.rmtree(replacement.parent)
    if reopen and not running():
        subprocess.run(["/usr/bin/open", TARGET], check=True)


def main(command, *args):
    setup()
    if command == "stage":
        with locked():
            stage(Path(args[0]).resolve(strict=True), args[1], recover(manifest()))
        return
    deadline = time.monotonic() + 7 * 86400
    while True:
        with locked():
            m = manifest()
            if command != "next" and (not m or (command in ("apply", "handoff") and args[0] != m["transactionId"])):
                return
            m = recover(m, command in ("handoff", "apply") and "--relaunch" in args)
            if not m and command != "next":
                return
            current = installed()
            if command == "next":
                floors = [v for v in (current, m and m["version"]) if v]
                if not floors:
                    require(not args or (len(args) == 2 and args[0] == "--base-version"), "Expected --base-version VERSION")
                    base = args[1] if args else "0.1.0"
                    floors.append(base + "-custom.0")
                major, minor, patch, build = max(map(version, floors))
                print(f"{major}.{minor}.{patch}-custom.{build + 1}")
                return
            floors = [v for v in (current, args[0] if command == "inspect" and args else None) if v]
            if any(version(m["version"]) <= version(v) for v in floors):
                remove(m)
                return
            if command == "handoff":
                trusted(HELPER)
                if "--relaunch" in args:
                    publish(INTENT, json.dumps(dict(transactionId=m["transactionId"], relaunch=True,
                                                   requestedByPid=os.getppid(), createdAt=now())).encode())
                subprocess.Popen(["/bin/sh", HELPER, "apply", m["transactionId"], "--wait"],
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 cwd="/", start_new_session=True)
                return
            if command == "inspect":
                require(verify(Path(m["stagedAppPath"])) == (m["version"], m["cdhash"]), "Candidate mismatch")
                print(json.dumps(m))
                return
            require(command == "apply", "Unknown operation")
            if not running() and apply(m, "--relaunch" in args):
                return
            if "--wait" not in args:
                print(f"Staged {m['version']}; running {current}", file=sys.stderr)
                sys.exit(75)
        # Keep the lock available for publication, inspection and replacement transactions.
        while READY.exists() and (TRANSACTIONS / args[0]).is_dir() and running():
            require(time.monotonic() < deadline, "Timed out waiting for application to exit")
            time.sleep(0.25)


try:
    main(*sys.argv[2:])
except Exception as error:
    print(error, file=sys.stderr)
    if sys.argv[2:3] in (["apply"], ["handoff"]) and ROOT.resolve() == ROOT and ROOT.is_dir():
        trusted(ROOT, True)
        with os.fdopen(os.open(ROOT / "apply.log", os.O_APPEND | os.O_NOFOLLOW | os.O_WRONLY | os.O_CREAT, 0o600), "a") as log:
            print(now(), error, file=log)
    sys.exit(1)
PY
