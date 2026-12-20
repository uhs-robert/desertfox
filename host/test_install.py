"""Runs install.sh against a temporary HOME with a stubbed curl. Nothing touches the real home folder or the network."""
import fcntl
import hashlib
import json
import os
import shutil
import stat
import subprocess
import tempfile
import unittest
from unittest import mock

from host_under_test import HOST_DIR, HOST_PATH, load_host

BRIDGE_PATH = os.path.join(HOST_DIR, "desertfox-bridge")
STABLE_PACKAGE_VERSION = "0.1.23"
CLI_PATH = os.path.join(HOST_DIR, "desertfox")

INSTALL = os.path.join(HOST_DIR, "install.sh")
RELEASE_BASE = "https://github.com/uhs-robert/desertfox/releases/download/v0.1.5"
MAIN_BASE = "https://raw.githubusercontent.com/uhs-robert/desertfox/main/host"

# The stub answers each URL from a route file ("url<TAB>path" per line), logs every URL, and fails like `curl -f` for the rest.
CURL_STUB = """#!/bin/sh
url=""; out=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
echo "$url" >> "$STUB_LOG"
path=$(awk -F'\\t' -v u="$url" '$1 == u { print $2 }' "$STUB_ROUTES")
[ -n "$path" ] || exit 22
cp "$path" "$out"
"""

TOOLS = ["sh", "sha256sum", "mktemp", "head", "grep", "cp", "chmod", "mv", "rm", "mkdir", "awk", "cat", "env", "dirname", "tr", "sed", "ln", "flock"]


def real_tool(name):
    path = shutil.which(name)
    if path is None:
        raise unittest.SkipTest(f"{name} not found")
    return path


class InstallCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = self.tmp.name
        self.home = os.path.join(root, "home")
        self.bin = os.path.join(root, "bin")
        self.served = os.path.join(root, "served")
        for directory in (self.home, self.bin, self.served):
            os.makedirs(directory)
        self.log = os.path.join(root, "curl.log")
        self.routes = os.path.join(root, "routes")
        open(self.log, "w").close()
        open(self.routes, "w").close()
        for name in TOOLS:
            os.symlink(real_tool(name), os.path.join(self.bin, name))
        os.symlink(real_tool("python3"), os.path.join(self.bin, "python3"))
        self.write_stub("curl", CURL_STUB)
        with open(HOST_PATH, "rb") as file:
            self.host_bytes = file.read()
        with open(BRIDGE_PATH, "rb") as file:
            self.bridge_bytes = file.read()
        with open(CLI_PATH, "rb") as file:
            self.cli_bytes = file.read()

    def write_stub(self, name, text):
        path = os.path.join(self.bin, name)
        if os.path.lexists(path):
            os.unlink(path)
        with open(path, "w") as file:
            file.write(text)
        os.chmod(path, 0o755)

    def serve(self, url, content):
        path = os.path.join(self.served, hashlib.sha256(url.encode()).hexdigest())
        with open(path, "wb") as file:
            file.write(content)
        # A second serve of the same URL replaces the first.
        with open(self.routes) as file:
            kept = [line for line in file if not line.startswith(f"{url}\t")]
        with open(self.routes, "w") as file:
            file.writelines(kept)
            file.write(f"{url}\t{path}\n")

    def serve_release(self, host_bytes=None):
        self.serve(f"{RELEASE_BASE}/desertfox-host", self.host_bytes if host_bytes is None else host_bytes)
        self.serve(f"{RELEASE_BASE}/desertfox-bridge", self.bridge_bytes)
        self.serve(f"{RELEASE_BASE}/desertfox", self.cli_bytes)

    def script_hashes(self):
        return {name: hashlib.sha256(data).hexdigest() for name, data in (("desertfox-host", self.host_bytes), ("desertfox-bridge", self.bridge_bytes), ("desertfox", self.cli_bytes))}

    def release_args(self, version="0.1.5", **changed):
        """The version and one --sha256 per script, the real hashes unless `changed` names another (keys use _ for -)."""
        hashes = self.script_hashes()
        hashes.update({name.replace("_", "-"): digest for name, digest in changed.items()})
        args = [version]
        for name, digest in hashes.items():
            if digest is not None:
                args += ["--sha256", f"{name}={digest}"]
        return args

    def serve_main(self, bridge_bytes=None):
        self.serve(f"{MAIN_BASE}/desertfox-host", self.host_bytes)
        self.serve(f"{MAIN_BASE}/desertfox-bridge", self.bridge_bytes if bridge_bytes is None else bridge_bytes)
        self.serve(f"{MAIN_BASE}/desertfox", self.cli_bytes)

    def run_install(self, *args):
        env = {"PATH": self.bin, "HOME": self.home, "STUB_LOG": self.log, "STUB_ROUTES": self.routes, "TMPDIR": self.tmp.name}
        return subprocess.run([os.path.join(self.bin, "sh"), INSTALL, *args], env=env, capture_output=True, text=True, timeout=60)

    def curl_urls(self):
        with open(self.log) as file:
            return file.read().split()

    @property
    def host_path(self):
        return os.path.join(self.home, ".local", "share", "desertfox", "desertfox-host")

    @property
    def manifest_path(self):
        return os.path.join(self.home, ".mozilla", "native-messaging-hosts", "desertfox_host.json")

    @property
    def bridge_path(self):
        return os.path.join(self.home, ".local", "share", "desertfox", "desertfox-bridge")

    @property
    def bridge_manifest_path(self):
        return os.path.join(self.home, ".mozilla", "native-messaging-hosts", "desertfox_bridge.json")

    @property
    def thunderbird_manifest_path(self):
        return os.path.join(self.home, ".mozilla", "native-messaging-hosts", "desertbird_bridge.json")

    @property
    def thunderbird_host_manifest_path(self):
        return os.path.join(self.home, ".mozilla", "native-messaging-hosts", "desertbird_host.json")

    def home_files(self):
        found = []
        for base, _, names in os.walk(self.home):
            found.extend(os.path.join(base, name) for name in names if name != "update.lock")
        return found

    def assert_nothing_installed(self):
        self.assertEqual(self.home_files(), [])


class ReleaseChannelTest(InstallCase):
    def test_version_installs_from_the_release_and_writes_the_manifest(self):
        self.serve_release()
        done = self.run_install(*self.release_args())
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.curl_urls(), [f"{RELEASE_BASE}/{name}" for name in ("desertfox-host", "desertfox-bridge", "desertfox")])
        self.assertIn("against the hashes the extension gave", done.stdout)
        self.assertNotIn("WARNING", done.stderr)
        with open(self.host_path, "rb") as file:
            self.assertEqual(file.read(), self.host_bytes)
        self.assertTrue(os.stat(self.host_path).st_mode & stat.S_IXUSR)
        with open(self.manifest_path) as file:
            manifest = json.load(file)
        self.assertEqual(manifest["name"], "desertfox_host")
        self.assertEqual(manifest["path"], self.host_path)
        self.assertEqual(manifest["type"], "stdio")
        self.assertEqual(manifest["allowed_extensions"], ["desertfox@uhs-robert"])

    def test_the_bridge_host_is_installed_beside_the_config_host(self):
        self.serve_release()
        self.assertEqual(self.run_install(*self.release_args()).returncode, 0)
        with open(self.bridge_path, "rb") as file:
            self.assertEqual(file.read(), self.bridge_bytes)
        self.assertTrue(os.stat(self.bridge_path).st_mode & stat.S_IXUSR)
        with open(self.bridge_manifest_path) as file:
            manifest = json.load(file)
        self.assertEqual(manifest["name"], "desertfox_bridge")
        self.assertEqual(manifest["path"], self.bridge_path)
        self.assertEqual(manifest["type"], "stdio")
        self.assertEqual(manifest["allowed_extensions"], ["desertfox@uhs-robert"])

    def test_the_thunderbird_manifest_starts_the_same_bridge_for_desertbird_only(self):
        self.serve_release()
        done = self.run_install(*self.release_args())
        self.assertEqual(done.returncode, 0, done.stderr)
        with open(self.thunderbird_manifest_path) as file:
            manifest = json.load(file)
        self.assertEqual(manifest, {
            "name": "desertbird_bridge", "description": "DesertBird bridge to a desktop shell", "path": self.bridge_path,
            "type": "stdio", "allowed_extensions": ["desertbird@uhs-robert"],
        })
        for path in (self.manifest_path, self.bridge_manifest_path):
            with open(path) as file:
                self.assertEqual(json.load(file)["allowed_extensions"], ["desertfox@uhs-robert"], "Thunderbird gets no Firefox manifest")
        self.assertIn("Return to Firefox or Thunderbird", done.stdout)

    def test_the_thunderbird_host_manifest_starts_the_config_host_for_desertbird_only(self):
        self.serve_release()
        self.assertEqual(self.run_install(*self.release_args()).returncode, 0)
        with open(self.thunderbird_host_manifest_path) as file:
            manifest = json.load(file)
        self.assertEqual(manifest, {
            "name": "desertbird_host", "description": "DesertBird config host and external editor", "path": self.host_path,
            "type": "stdio", "allowed_extensions": ["desertbird@uhs-robert"],
        })

    def test_the_manifests_match_what_self_update_writes(self):
        # The updater counts an install as current only when its manifests match these bytes, so a drift here makes every update rewrite them.
        self.serve_release()
        self.assertEqual(self.run_install(*self.release_args()).returncode, 0)
        updater = load_host()
        scripts = {name: os.path.join(os.path.dirname(self.host_path), name) for name in updater.UPDATE_SCRIPTS}
        for name in updater.MANIFESTS:
            with open(os.path.join(os.path.dirname(self.manifest_path), name + ".json"), "rb") as file:
                self.assertEqual(file.read(), updater.manifest_bytes(name, scripts), name)

    def test_the_command_line_is_installed_and_linked_into_local_bin(self):
        self.serve_release()
        self.assertEqual(self.run_install(*self.release_args()).returncode, 0)
        cli_path = os.path.join(self.home, ".local", "share", "desertfox", "desertfox")
        with open(cli_path, "rb") as file:
            self.assertEqual(file.read(), self.cli_bytes)
        self.assertTrue(os.stat(cli_path).st_mode & stat.S_IXUSR)
        link_path = os.path.join(self.home, ".local", "bin", "desertfox")
        self.assertEqual(os.readlink(link_path), cli_path)
        self.assertEqual(self.run_install(*self.release_args()).returncode, 0, "a rerun replaces the link")

    def test_a_file_already_at_the_link_path_is_left_alone(self):
        self.serve_release()
        link_path = os.path.join(self.home, ".local", "bin", "desertfox")
        os.makedirs(os.path.dirname(link_path))
        with open(link_path, "w") as file:
            file.write("mine")
        done = self.run_install(*self.release_args())
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("Left %s alone" % link_path, done.stdout)
        with open(link_path) as file:
            self.assertEqual(file.read(), "mine")

    def test_a_wrong_command_line_hash_installs_nothing(self):
        self.serve_release()
        done = self.run_install(*self.release_args(desertfox="0" * 64))
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("checksum mismatch for desertfox ", done.stderr)
        self.assert_nothing_installed()

    def test_a_wrong_bridge_hash_installs_neither_host(self):
        self.serve_release()
        done = self.run_install(*self.release_args(desertfox_bridge="0" * 64))
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("checksum mismatch for desertfox-bridge", done.stderr)
        self.assert_nothing_installed()

    def test_a_wrong_host_hash_refuses_and_installs_nothing(self):
        self.serve_release()
        done = self.run_install(*self.release_args(desertfox_host="0" * 64))
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("checksum mismatch for desertfox-host", done.stderr)
        self.assert_nothing_installed()

    def test_a_replaced_host_with_its_own_checksum_file_is_refused(self):
        tampered = self.host_bytes + b"\nimport os\n"
        self.serve_release(host_bytes=tampered)
        self.serve(f"{RELEASE_BASE}/desertfox-host.sha256", f"{hashlib.sha256(tampered).hexdigest()}  desertfox-host\n".encode())
        done = self.run_install(*self.release_args())
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("checksum mismatch for desertfox-host", done.stderr)
        self.assertNotIn(f"{RELEASE_BASE}/desertfox-host.sha256", self.curl_urls())
        self.assert_nothing_installed()

    def test_mismatch_leaves_an_earlier_install_untouched(self):
        self.serve_release()
        self.assertEqual(self.run_install(*self.release_args()).returncode, 0)
        self.assertNotEqual(self.run_install(*self.release_args(desertfox_host="f" * 64)).returncode, 0)
        with open(self.host_path, "rb") as file:
            self.assertEqual(file.read(), self.host_bytes)

    def test_a_missing_hash_refuses_before_any_fetch(self):
        self.serve_release()
        for name in ("desertfox_host", "desertfox_bridge", "desertfox"):
            done = self.run_install(*self.release_args(**{name: None}))
            self.assertNotEqual(done.returncode, 0, name)
            self.assertIn(f"no hash given for {name.replace('_', '-')}", done.stderr)
        self.assertEqual(self.curl_urls(), [])
        self.assert_nothing_installed()

    def test_a_malformed_hash_argument_refuses_before_any_fetch(self):
        self.serve_release()
        good = self.script_hashes()["desertfox-host"]
        for value in ("desertfox-host", f"desertfox-host={good[:-1]}", f"desertfox-host={good.upper()}", f"desertfox-host={good}x", f"install.sh={good}", ""):
            done = self.run_install(*self.release_args(desertfox_host=None), "--sha256", value)
            self.assertNotEqual(done.returncode, 0, value)
        done = self.run_install(*self.release_args(), "--sha256", f"desertfox-host={good}")
        self.assertIn("more than one hash given for desertfox-host", done.stderr)
        self.assertNotEqual(self.run_install("0.1.5", "--sha256").returncode, 0)
        self.assertEqual(self.curl_urls(), [])
        self.assert_nothing_installed()

    def test_missing_release_asset_reports_the_url(self):
        done = self.run_install(*self.release_args())
        self.assertNotEqual(done.returncode, 0)
        self.assertIn(f"{RELEASE_BASE}/desertfox-host", done.stderr)
        self.assert_nothing_installed()

    def test_rerun_is_idempotent(self):
        self.serve_release()
        self.assertEqual(self.run_install(*self.release_args()).returncode, 0)
        self.assertEqual(self.run_install(*self.release_args()).returncode, 0)
        self.assertEqual(len(self.home_files()), 8)


class MainChannelTest(InstallCase):
    def test_main_fetches_from_the_main_branch_with_no_checksum_and_warns(self):
        self.serve_main()
        done = self.run_install("main")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("WARNING: installing the host from the main branch with no checksum", done.stderr)
        self.assertEqual(self.curl_urls(), [f"{MAIN_BASE}/{name}" for name in ("desertfox-host", "desertfox-bridge", "desertfox")])
        self.assertTrue(os.path.isfile(self.manifest_path))
        self.assertTrue(os.path.isfile(self.bridge_manifest_path))
        self.assertTrue(os.path.isfile(self.thunderbird_manifest_path))

    def test_channel_flag_overrides_a_version(self):
        self.serve_main()
        done = self.run_install(*self.release_args(), "--channel", "main")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("WARNING", done.stderr)
        self.assertEqual(self.curl_urls(), [f"{MAIN_BASE}/{name}" for name in ("desertfox-host", "desertfox-bridge", "desertfox")])

    def test_a_page_that_is_not_the_host_is_refused(self):
        self.serve_main(bridge_bytes=b"<html>404</html>\n")
        done = self.run_install("main")
        self.assertNotEqual(done.returncode, 0)
        self.assert_nothing_installed()


class DataFolderTest(InstallCase):
    def run_with_xdg(self, value):
        self.serve_main()
        env = {"PATH": self.bin, "HOME": self.home, "STUB_LOG": self.log, "STUB_ROUTES": self.routes, "TMPDIR": self.tmp.name, "XDG_DATA_HOME": value}
        return subprocess.run([os.path.join(self.bin, "sh"), INSTALL, "main"], env=env, capture_output=True, text=True, timeout=60)

    def test_relative_xdg_data_home_is_ignored(self):
        done = self.run_with_xdg("relative/data")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(os.path.isfile(self.host_path))
        self.assertFalse(os.path.exists(os.path.join(self.home, "relative")))

    def test_absolute_xdg_data_home_is_used(self):
        data_home = os.path.join(self.tmp.name, "xdg_data")
        done = self.run_with_xdg(data_home)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(os.path.isfile(os.path.join(data_home, "desertfox", "desertfox-host")))
        with open(self.manifest_path) as file:
            self.assertEqual(json.load(file)["path"], os.path.join(data_home, "desertfox", "desertfox-host"))


class TruncatedScriptTest(InstallCase):
    def test_a_script_cut_before_the_last_line_installs_nothing(self):
        with open(INSTALL) as file:
            lines = file.read().splitlines()
        self.assertEqual(lines[-1], 'main "$@"')
        cut = os.path.join(self.tmp.name, "cut.sh")
        with open(cut, "w") as file:
            file.write("\n".join(lines[:-1]))
        self.serve_main()
        env = {"PATH": self.bin, "HOME": self.home, "STUB_LOG": self.log, "STUB_ROUTES": self.routes, "TMPDIR": self.tmp.name}
        done = subprocess.run([os.path.join(self.bin, "sh"), cut, "main"], env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0)
        self.assertEqual(self.curl_urls(), [])
        self.assert_nothing_installed()


class ArgumentAndPythonTest(InstallCase):
    def test_bad_arguments_stop_before_any_fetch(self):
        for args in ((), ("1.2",), ("0.1.5; rm -rf",), ("--bogus", "main"), ("--channel", "beta", "0.1.5"), ("0.1.5", "0.1.6")):
            done = self.run_install(*args)
            self.assertNotEqual(done.returncode, 0, args)
        self.assertEqual(self.curl_urls(), [])
        self.assert_nothing_installed()

    def test_without_python3_it_prints_an_error_and_stops(self):
        os.unlink(os.path.join(self.bin, "python3"))
        self.serve_main()
        done = self.run_install("main")
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("python3 3.9 or newer is required", done.stderr)
        self.assertEqual(self.curl_urls(), [])
        self.assert_nothing_installed()

    def test_python_3_8_is_refused(self):
        os.unlink(os.path.join(self.bin, "python3"))
        self.write_stub("python3", "#!/bin/sh\ncase \"$*\" in *'sys.version_info >='*) exit 1 ;; *) echo 3.8 ;; esac\n")
        self.serve_main()
        done = self.run_install("main")
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("3.8", done.stderr)
        self.assert_nothing_installed()


class HelpPageCommandTest(InstallCase):
    """Runs the exact line the Help page shows for a release build, as a terminal would, against the stubbed release."""

    def setUp(self):
        super().setUp()
        self.node = shutil.which("node")
        if self.node is None:
            self.skipTest("node not found")
        with open(INSTALL, "rb") as file:
            self.install_bytes = file.read()

    def shown_command(self, install_sh=None):
        hashes = {"install_sh": install_sh or hashlib.sha256(self.install_bytes).hexdigest(), "sha256": self.script_hashes()}
        script = "const { release_install_command } = await import(process.argv[1]); console.log(release_install_command('0.1.5', JSON.parse(process.argv[2])));"
        module = os.path.join(os.path.dirname(HOST_DIR), "src", "shared", "native_host.ts")
        done = subprocess.run([self.node, "--no-warnings", "--input-type=module", "-e", script, module, json.dumps(hashes)], capture_output=True, text=True, timeout=60, check=True)
        return done.stdout.strip()

    def run_shown(self, command, shell="sh"):
        env = {"PATH": self.bin, "HOME": self.home, "STUB_LOG": self.log, "STUB_ROUTES": self.routes, "TMPDIR": self.tmp.name}
        return subprocess.run([real_tool(shell), "-c", command], env=env, capture_output=True, text=True, timeout=60)

    def leftover_temp_files(self):
        return [name for name in os.listdir(self.tmp.name) if name.startswith("tmp.")]

    def test_the_shown_command_installs_a_release_and_removes_its_temp_file(self):
        self.serve(f"{RELEASE_BASE}/install.sh", self.install_bytes)
        self.serve_release()
        for shell in ("sh", "bash", "zsh"):
            if shell != "sh" and shutil.which(shell) is None:
                continue
            done = self.run_shown(self.shown_command(), shell)
            self.assertEqual(done.returncode, 0, f"{shell}: {done.stderr}")
            self.assertTrue(os.path.isfile(self.host_path))
            self.assertEqual(self.leftover_temp_files(), [], shell)

    def test_a_changed_install_script_never_runs(self):
        self.serve(f"{RELEASE_BASE}/install.sh", self.install_bytes + b"\n# changed\n")
        self.serve_release()
        done = self.run_shown(self.shown_command())
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("FAILED", done.stdout + done.stderr)
        self.assertEqual(self.curl_urls(), [f"{RELEASE_BASE}/install.sh"])
        self.assert_nothing_installed()
        self.assertEqual(self.leftover_temp_files(), [])

    def test_a_missing_install_script_stops_the_line(self):
        self.serve_release()
        done = self.run_shown(self.shown_command())
        self.assertNotEqual(done.returncode, 0)
        self.assert_nothing_installed()
        self.assertEqual(self.leftover_temp_files(), [])

    def test_a_changed_host_is_refused_by_the_hashes_in_the_line(self):
        self.serve(f"{RELEASE_BASE}/install.sh", self.install_bytes)
        self.serve_release(host_bytes=self.host_bytes + b"\n# changed\n")
        done = self.run_shown(self.shown_command())
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("checksum mismatch for desertfox-host", done.stderr)
        self.assert_nothing_installed()
        self.assertEqual(self.leftover_temp_files(), [])


GH_STUB = """#!/bin/sh
echo "$@" >> "$GH_LOG"
# `run list` answers the id it would print after the jq filter: 0 before the dispatch, 42 after.
if [ "$1 $2" = "run list" ]; then
  if [ -f "$GH_LOG.dispatched" ]; then echo 42; else echo 0; fi
  exit 0
fi
[ "$1 $2" = "workflow run" ] && touch "$GH_LOG.dispatched"
for arg in "$@"; do
  [ -f "$arg" ] && cp "$arg" "$GH_OUT/"
done
exit 0
"""


class UpdateLockTest(InstallCase):
    """install.sh and the host's self_update share update.lock in the data folder (XDG_RUNTIME_DIR is unset here), so only one stages .new files."""

    @property
    def lock_path(self):
        return os.path.join(self.home, ".local", "share", "desertfox", "update.lock")

    def hold_lock(self):
        os.makedirs(os.path.dirname(self.lock_path), exist_ok=True)
        descriptor = os.open(self.lock_path, os.O_RDWR | os.O_CREAT, 0o600)
        self.addCleanup(lambda: os.path.exists("/proc/self/fd/%d" % descriptor) and os.close(descriptor))
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return descriptor

    def test_install_during_an_update_fails_and_writes_nothing(self):
        self.serve_release()
        self.hold_lock()
        done = self.run_install(*self.release_args())
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("update running", done.stderr)
        self.assert_nothing_installed()

    def test_install_goes_through_once_the_updater_lets_go(self):
        self.serve_release()
        descriptor = self.hold_lock()
        self.assertNotEqual(self.run_install(*self.release_args()).returncode, 0)
        os.close(descriptor)
        done = self.run_install(*self.release_args())
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(os.path.exists(self.host_path))

    def test_a_finished_install_leaves_the_lock_free(self):
        self.serve_release()
        done = self.run_install(*self.release_args())
        self.assertEqual(done.returncode, 0, done.stderr)
        self.hold_lock()

    def test_the_lock_is_held_while_the_files_are_staged(self):
        # A chmod stub runs on each staged .new file. It reports whether the lock was held at that moment.
        self.serve_release()
        probe = os.path.join(self.tmp.name, "probe.log")
        real_chmod = real_tool("chmod")
        self.write_stub(
            "chmod",
            f"""#!/bin/sh
if python3 -I -c 'import fcntl, sys
fd = open(sys.argv[1], "a")
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError:
    sys.exit(0)
sys.exit(1)' "{self.lock_path}"; then echo held >> "{probe}"; else echo free >> "{probe}"; fi
exec {real_chmod} "$@"
""",
        )
        done = self.run_install(*self.release_args())
        self.assertEqual(done.returncode, 0, done.stderr)
        with open(probe) as file:
            seen = file.read().split()
        self.assertEqual(seen, ["held"] * 3)


class ReleaseStepTest(InstallCase):
    """`just release_publish` against a stubbed gh, then the install script against the assets it would upload."""

    def setUp(self):
        super().setUp()
        for tool in ("just", "jq", "sha256sum", "bash", "cat", "cp", "sed", "grep", "cut"):
            if shutil.which(tool) is None:
                self.skipTest(f"{tool} not found")
        self.gh_out = os.path.join(self.tmp.name, "gh_out")
        os.makedirs(self.gh_out)
        self.gh_log = os.path.join(self.tmp.name, "gh.log")
        self.stub_bin = os.path.join(self.tmp.name, "stub_bin")
        os.makedirs(self.stub_bin)
        gh = os.path.join(self.stub_bin, "gh")
        with open(gh, "w") as file:
            file.write(GH_STUB)
        os.chmod(gh, 0o755)

        self.assets = os.path.join(self.tmp.name, "release-assets")
        self.xpi = os.path.join(self.tmp.name, "signed.xpi")
        with open(self.xpi, "wb") as file:
            file.write(b"signed xpi bytes")

    def just(self, recipe, *args, cwd=None, **extra_env):
        env = dict(os.environ, PATH=self.stub_bin + os.pathsep + os.environ["PATH"], GH_LOG=self.gh_log, GH_OUT=self.gh_out, RELEASE_ASSETS_DIR=self.assets, **extra_env)
        return subprocess.run(["just", "--yes", recipe, *args], cwd=cwd or os.path.dirname(HOST_DIR), env=env, capture_output=True, text=True, timeout=60)

    def publish(self, **extra_env):
        stamp = self.just("release_stamp", self.package_version())
        self.assertEqual(stamp.returncode, 0, stamp.stderr)
        return self.just("release_publish", self.package_version(), self.xpi, **extra_env)

    def package_version(self):
        with open(os.path.join(os.path.dirname(HOST_DIR), "src", "manifest.json")) as file:
            return json.load(file)["version"]

    def test_stamp_writes_the_version_into_both_hosts_before_hashing(self):
        self.assertEqual(self.just("release_stamp", self.package_version()).returncode, 0)
        version = self.package_version()
        with open(os.path.join(self.assets, "host_sha256.json")) as file:
            hashes = json.load(file)
        self.assertEqual(hashes["version"], version)
        self.assertEqual(sorted(hashes), ["install_sh", "module_tar", "sha256", "version"])
        self.assertEqual(sorted(hashes["sha256"]), ["desertfox", "desertfox-bridge", "desertfox-host"], "self_update takes exactly these three")
        with open(INSTALL, "rb") as file:
            self.assertEqual(hashes["install_sh"], hashlib.sha256(file.read()).hexdigest())
        with open(os.path.join(self.assets, "desertfox-module.tar"), "rb") as file:
            self.assertEqual(hashes["module_tar"], hashlib.sha256(file.read()).hexdigest())
        for name, expected in hashes["sha256"].items():
            with open(os.path.join(self.assets, name), "rb") as file:
                data = file.read()
            self.assertEqual(hashlib.sha256(data).hexdigest(), expected, name)
            with open(os.path.join(self.assets, name + ".sha256")) as file:
                self.assertEqual(file.read(), f"{expected}  {name}\n")
            if name != "desertfox":
                self.assertIn(f'\nRELEASE_VERSION = "{version}"\n'.encode(), data)
                self.assertNotIn(b'RELEASE_VERSION = "dev"', data)
        with open(HOST_PATH, "rb") as file:
            self.assertIn(b'\nRELEASE_VERSION = "dev"\n', file.read(), "the repo copy keeps the placeholder")

    def test_publish_with_no_xpi_uploads_the_hosts_and_the_module_only(self):
        self.assertEqual(self.just("release_stamp", self.package_version()).returncode, 0)
        done = self.just("release_publish", self.package_version())
        self.assertEqual(done.returncode, 0, done.stderr)
        with open(self.gh_log) as file:
            logged = file.read()
        self.assertIn("install.sh", logged)
        self.assertIn(f"{self.assets}/desertfox-module.tar", logged)
        self.assertNotIn(".xpi", logged)
        self.assertIn("the release carries the hosts and the module only.", done.stdout)

    def test_publish_passes_the_notes_file_to_gh(self):
        self.assertEqual(self.just("release_stamp", self.package_version()).returncode, 0)
        notes = os.path.join(self.tmp.name, "notes.md")
        with open(notes, "w") as file:
            file.write("What changed.\n")
        done = self.just("release_publish", self.package_version(), self.xpi, notes)
        self.assertEqual(done.returncode, 0, done.stderr)
        with open(self.gh_log) as file:
            logged = file.read()
        self.assertIn(f"--notes-file {notes}", logged)
        self.assertNotIn("Native hosts", logged)

    def test_publish_refuses_a_missing_or_empty_notes_file_before_gh(self):
        self.assertEqual(self.just("release_stamp", self.package_version()).returncode, 0)
        empty = os.path.join(self.tmp.name, "empty.md")
        open(empty, "w").close()
        for notes in (empty, os.path.join(self.tmp.name, "none.md")):
            done = self.just("release_publish", self.package_version(), self.xpi, notes)
            self.assertNotEqual(done.returncode, 0)
            self.assertIn("missing or empty", done.stderr)
        self.assertFalse(os.path.exists(self.gh_log))

    def test_release_checks_its_notes_before_any_other_step(self):
        # Reads the recipe instead of running it: a run would bump, sign and push.
        body = self.just("--show", "release").stdout
        guard = body.index("release_notes.mjs next")
        for step in ("just release_guard", "just release_version_guard", "just install_deps", "just release_bump", "gh auth", "just release_submit_listed", "just release_commit_push"):
            self.assertLess(guard, body.index(step), step)
        self.assertLess(body.index("just release_guard"), body.index("just release_version_guard"))
        self.assertLess(body.index("just release_version_guard"), body.index("just install_deps"), "the version guard runs before anything changes")
        self.assertLess(body.index("just release_version_guard"), body.index("head_before_bump=$("))
        reset_line = body.index('then just release_notes_reset "$version"; fi')
        self.assertIn('[ "${RELEASE_DRY_RUN:-}" != "1" ]', body[reset_line - 60 : reset_line], "a dry run publishes nothing, so it must not reset")
        self.assertLess(body.index('cp "$notes_source" "$notes_snapshot"'), body.index('text "$notes_snapshot"'), "the notes come from the snapshot")
        self.assertLess(body.index('\n    just release_publish "$version"'), reset_line, "RELEASE.md changes only after the publish and the submit")

    def notes_tool(self, *args):
        return subprocess.run(["node", "tools/release_notes.mjs", *args], cwd=os.path.dirname(HOST_DIR), capture_output=True, text=True, timeout=30)

    def notes_file(self, text):
        path = os.path.join(self.tmp.name, "RELEASE.md")
        with open(path, "w") as file:
            file.write(text)
        return path

    def test_notes_tool_prints_the_next_release_section_under_the_version_heading(self):
        path = self.notes_file("# Next release\n\nNew thing.\n\n```\n# not a heading\n```\n\n# DesertFox 1.0.0\n\nOld.\n")
        done = self.notes_tool("text", path, "1.0.1")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout, "# DesertFox 1.0.1\n\nNew thing.\n\n```\n# not a heading\n```\n")

    def test_notes_tool_keeps_the_indentation_of_the_first_line(self):
        path = self.notes_file("# Next release\n\n\n    code\n  tail  \n\n# DesertFox 1.0.0\n")
        self.assertEqual(self.notes_tool("next", path).stdout, "    code\n  tail  \n")

    def test_notes_tool_refuses_a_missing_file_a_missing_section_and_an_empty_section(self):
        for text in (None, "# DesertFox 1.0.0\n\nOld.\n", "# Next release\n\n  \n# DesertFox 1.0.0\n\nOld.\n"):
            path = os.path.join(self.tmp.name, "none.md") if text is None else self.notes_file(text)
            done = self.notes_tool("next", path)
            self.assertNotEqual(done.returncode, 0, text)
            self.assertEqual(done.stdout, "")

    def test_notes_tool_fences_close_only_on_a_matching_marker(self):
        path = self.notes_file("# Next release\n\nA\n\n````\n```\n# x\n````\n\n```\n~~~\n# y\n```\n\n# DesertFox 1.0.0\n\nOld.\n")
        done = self.notes_tool("next", path)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout, "A\n\n````\n```\n# x\n````\n\n```\n~~~\n# y\n```\n")

    def snapshot_of(self, path):
        snapshot = os.path.join(self.tmp.name, "snapshot.md")
        shutil.copy(path, snapshot)
        return snapshot

    def test_notes_tool_reset_leaves_only_an_empty_next_release_section(self):
        path = self.notes_file("# Next release\n\nNew thing.\n\n# DesertFox 1.0.0\n\nOld.\n")
        self.assertEqual(self.notes_tool("reset", path, self.snapshot_of(path)).returncode, 0)
        with open(path) as file:
            self.assertEqual(file.read(), "# Next release\n\n")

    def test_notes_tool_reset_keeps_a_file_that_changed_after_the_snapshot(self):
        path = self.notes_file("# Next release\n\nNew thing.\n")
        snapshot = self.snapshot_of(path)
        with open(path, "a") as file:
            file.write("Added later.\n")
        done = self.notes_tool("reset", path, snapshot)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("changed after", done.stdout)
        with open(path) as file:
            self.assertEqual(file.read(), "# Next release\n\nNew thing.\nAdded later.\n")

    def test_release_notes_reset_recipe_follows_the_snapshot_of_its_version(self):
        path = self.notes_file("# Next release\n\nNew thing.\n")
        os.makedirs(self.assets, exist_ok=True)
        shutil.copy(path, os.path.join(self.assets, "release-notes-1.0.1.source.md"))
        done = self.just("release_notes_reset", "1.0.1", RELEASE_NOTES_FILE=path)
        self.assertEqual(done.returncode, 0, done.stderr)
        with open(path) as file:
            self.assertEqual(file.read(), "# Next release\n\n")
        self.notes_file("# Next release\n\nEdited.\n")
        done = self.just("release_notes_reset", "1.0.1", RELEASE_NOTES_FILE=path)
        self.assertIn("changed after", done.stdout)
        with open(path) as file:
            self.assertEqual(file.read(), "# Next release\n\nEdited.\n")

    def test_publish_refuses_without_a_stamp_of_this_version(self):
        done = self.just("release_publish", self.package_version(), self.xpi)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("just release_stamp", done.stderr)
        self.assertFalse(os.path.exists(self.gh_log))

    def test_publish_refuses_a_stamped_file_changed_after_hashing(self):
        self.assertEqual(self.just("release_stamp", self.package_version()).returncode, 0)
        with open(os.path.join(self.assets, "desertfox"), "ab") as file:
            file.write(b"\n# changed\n")
        done = self.just("release_publish", self.package_version(), self.xpi)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("no longer matches its checksum", done.stderr)
        self.assertFalse(os.path.exists(self.gh_log))

    def test_publish_refuses_an_install_script_changed_after_hashing(self):
        self.assertEqual(self.just("release_stamp", self.package_version()).returncode, 0)
        with open(os.path.join(self.assets, "install.sh"), "ab") as file:
            file.write(b"\n# changed\n")
        done = self.just("release_publish", self.package_version(), self.xpi)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("install.sh does not match install_sh", done.stderr)
        self.assertFalse(os.path.exists(self.gh_log))

    def test_publish_refuses_a_changed_or_missing_module_tar_before_gh(self):
        tar = os.path.join(self.assets, "desertfox-module.tar")

        def change():
            with open(tar, "r+b") as file:
                file.write(b"!")

        def truncate():
            open(tar, "wb").close()

        for spoil in (change, truncate, lambda: os.remove(tar)):
            for extra in ({}, {"RELEASE_DRY_RUN": "1"}):
                with self.subTest(spoil=spoil.__name__, **extra):
                    self.assertEqual(self.just("release_stamp", self.package_version()).returncode, 0)
                    spoil()
                    done = self.just("release_publish", self.package_version(), self.xpi, **extra)
                    self.assertNotEqual(done.returncode, 0)
                    self.assertIn("desertfox-module.tar does not match module_tar in host_sha256.json", done.stderr)
                    self.assertNotIn("gh release create", done.stdout)
                    self.assertFalse(os.path.exists(self.gh_log))

    def test_publish_refuses_a_stamp_that_has_no_module_hash(self):
        self.assertEqual(self.just("release_stamp", self.package_version()).returncode, 0)
        hashes_path = os.path.join(self.assets, "host_sha256.json")
        with open(hashes_path) as file:
            hashes = json.load(file)
        for missing in (lambda: hashes.pop("module_tar"), lambda: os.remove(os.path.join(self.assets, "desertfox-module.tar"))):
            missing()
            with open(hashes_path, "w") as file:
                json.dump(hashes, file)
            done = self.just("release_publish", self.package_version(), self.xpi)
            self.assertNotEqual(done.returncode, 0)
            self.assertIn("does not match module_tar", done.stderr)
            self.assertFalse(os.path.exists(self.gh_log))

    def release_work_dir(self, version):
        """A throwaway repo with the justfile, the stamp script, the host scripts and package.json at `version`."""
        repo_root = os.path.dirname(HOST_DIR)
        work = os.path.join(self.tmp.name, "work-" + version)
        os.makedirs(os.path.join(work, "host"))
        os.makedirs(os.path.join(work, "src"))
        os.makedirs(os.path.join(work, "tools"))
        shutil.copy(os.path.join(repo_root, "justfile"), work)
        for name in ("release_stamp.mjs", "module_tar.mjs"):
            shutil.copy(os.path.join(repo_root, "tools", name), os.path.join(work, "tools"))
        shutil.copytree(os.path.join(repo_root, "browser_module"), os.path.join(work, "browser_module"))
        for name in ("desertfox-host", "desertfox-bridge", "desertfox", "install.sh"):
            shutil.copy(os.path.join(HOST_DIR, name), os.path.join(work, "host"))
        subprocess.run(["git", "init", "-q"], cwd=work, check=True)
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@e", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "base"], cwd=work, check=True, env=dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull))
        with open(os.path.join(work, "package.json"), "w") as file:
            file.write(json.dumps({"version": STABLE_PACKAGE_VERSION}))
        self.write_manifest_version(work, version)
        return work

    def write_manifest_version(self, work, version):
        with open(os.path.join(work, "src", "manifest.json"), "w") as file:
            file.write(json.dumps({"version": version}))

    def test_a_beta_version_publishes_a_prerelease_and_a_bad_version_stamps_nothing(self):
        work = self.release_work_dir("0.2.0.3")
        self.assertEqual(self.just("release_stamp", "0.2.0.3", cwd=work).returncode, 0)
        done = self.just("release_publish", "0.2.0.3", self.xpi, cwd=work)
        self.assertEqual(done.returncode, 0, done.stderr)
        with open(self.gh_log) as file:
            logged = file.read()
        self.assertTrue(logged.startswith("release create v0.2.0.3 "), logged)
        self.assertIn("--prerelease", logged)
        with open(os.path.join(work, "package.json")) as file:
            self.assertEqual(json.load(file)["version"], STABLE_PACKAGE_VERSION, "a beta never lands in package.json")
        self.write_manifest_version(work, "0.2.0-beta.3")
        done = self.just("release_stamp", "0.2.0-beta.3", cwd=work)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("not x.y.z or x.y.z.N", done.stderr)

    def test_a_stable_version_is_not_a_prerelease(self):
        work = self.release_work_dir("0.2.0")
        self.assertEqual(self.just("release_stamp", "0.2.0", cwd=work).returncode, 0)
        done = self.just("release_publish", "0.2.0", self.xpi, cwd=work)
        self.assertEqual(done.returncode, 0, done.stderr)
        with open(self.gh_log) as file:
            logged = file.read()
        self.assertTrue(logged.startswith("release create v0.2.0 "), logged)
        self.assertNotIn("--prerelease", logged)

    def test_publish_refuses_a_file_that_matches_its_sha256_but_not_the_hashes_the_build_carries(self):
        self.assertEqual(self.just("release_stamp", self.package_version()).returncode, 0)
        cli = os.path.join(self.assets, "desertfox")
        with open(cli, "ab") as file:
            file.write(b"\n# edited after the stamp\n")
        with open(cli, "rb") as file:
            digest = hashlib.sha256(file.read()).hexdigest()
        with open(cli + ".sha256", "w") as file:
            file.write(f"{digest}  desertfox\n")
        done = self.just("release_publish", self.package_version(), self.xpi)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("does not match its hash in host_sha256.json", done.stderr)
        self.assertFalse(os.path.exists(self.gh_log))

    def test_publish_uploads_the_hosts_the_command_line_checksums_and_script_for_the_package_version(self):
        done = self.publish()
        self.assertEqual(done.returncode, 0, done.stderr)
        version = self.package_version()
        with open(self.gh_log) as file:
            logged = file.read()
        self.assertTrue(logged.startswith(f"release create v{version} "), logged)
        self.assertEqual(sorted(os.listdir(self.gh_out)), sorted(["desertfox", "desertfox-bridge", "desertfox-bridge.sha256", "desertfox-host", "desertfox-host.sha256", "desertfox.sha256", f"desertfox-{version}.xpi", "desertfox-module.tar", "install.sh"]))
        self.assertIn(f"/desertfox-{version}.xpi ", logged)

    def test_uploaded_assets_install_through_the_script_with_the_hashes_the_build_embeds(self):
        self.assertEqual(self.publish().returncode, 0)
        with open(os.path.join(self.assets, "host_sha256.json")) as file:
            hashes = json.load(file)["sha256"]
        for name in ("desertfox-host", "desertfox-bridge", "desertfox"):
            with open(os.path.join(self.gh_out, name), "rb") as file:
                self.serve(f"{RELEASE_BASE}/{name}", file.read())
        done = self.run_install(*self.release_args(**{name.replace("-", "_"): digest for name, digest in hashes.items()}))
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_uploaded_assets_pass_the_updater_with_the_hashes_the_build_embeds(self):
        self.assertEqual(self.publish().returncode, 0)
        version = self.package_version()
        with open(os.path.join(self.assets, "host_sha256.json")) as file:
            hashes = json.load(file)["sha256"]
        data_dir = os.path.join(self.home, ".local", "share", "desertfox")
        os.makedirs(data_dir)
        os.makedirs(os.path.join(self.home, ".mozilla", "native-messaging-hosts"))
        installed = os.path.join(data_dir, "desertfox-host")
        with open(installed, "wb") as file:
            file.write(self.host_bytes.replace(b'RELEASE_VERSION = "dev"', b'RELEASE_VERSION = "0.0.1"'))
        base = f"https://github.com/uhs-robert/desertfox/releases/download/v{version}/"

        def fetch(url):
            self.assertTrue(url.startswith(base), url)
            with open(os.path.join(self.gh_out, url[len(base):]), "rb") as file:
                return file.read()

        updater = load_host()
        with mock.patch.dict(os.environ, {"HOME": self.home, "XDG_RUNTIME_DIR": self.tmp.name}):
            result = updater.self_update({"cmd": "self_update", "version": version, "sha256": hashes}, fetch=fetch, host_file=installed, current="0.0.1")
        self.assertTrue(result["updated"])
        with open(installed, "rb") as file:
            self.assertIn(f'RELEASE_VERSION = "{version}"'.encode(), file.read())

    def test_release_targets_the_head_commit(self):
        done = self.publish()
        self.assertEqual(done.returncode, 0, done.stderr)
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=os.path.dirname(HOST_DIR), capture_output=True, text=True).stdout.strip()
        with open(self.gh_log) as file:
            self.assertIn(f"--target {head}", file.read())

    def test_bump_is_committed_and_pushed_before_the_tag(self):
        """Runs the commit and push step in a throwaway repo with a local bare remote."""
        repo_root = os.path.dirname(HOST_DIR)
        work = os.path.join(self.tmp.name, "work")
        remote = os.path.join(self.tmp.name, "remote.git")
        os.makedirs(os.path.join(work, "src"))
        shutil.copy(os.path.join(repo_root, "justfile"), work)
        # The user's global git config (a signing key, hooks) must not decide this test.
        git_env = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@e", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@e")

        def git(*args, cwd=work):
            return subprocess.run(["git", *args], cwd=cwd, env=git_env, capture_output=True, text=True, check=True).stdout.strip()

        git("init", "-q", "--bare", remote, cwd=self.tmp.name)
        git("init", "-q", "-b", "release-branch")
        git("remote", "add", "origin", remote)
        for name, text in (("package.json", '{"version": "0.0.1"}'), ("package-lock.json", "{}"), ("src/manifest.json", "{}"), ("other.txt", "keep")):
            with open(os.path.join(work, name), "w") as file:
                file.write(text)
        git("add", "-A")
        git("commit", "-q", "-m", "base")
        with open(os.path.join(work, "package.json"), "w") as file:
            file.write('{"version": "0.0.2"}')
        with open(os.path.join(work, "other.txt"), "w") as file:
            file.write("unrelated edit")
        done = subprocess.run(["just", "release_commit_push"], cwd=work, env=git_env, capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(git("log", "-1", "--format=%s"), "chore(release): bump version to 0.0.2")
        self.assertEqual(git("rev-parse", "HEAD"), git("rev-parse", "release-branch", cwd=remote))
        self.assertEqual(git("status", "--porcelain"), "M other.txt")

    def test_failed_push_names_the_recovery_recipes_and_a_rerun_does_not_recommit(self):
        repo_root = os.path.dirname(HOST_DIR)
        work = os.path.join(self.tmp.name, "work2")
        os.makedirs(os.path.join(work, "src"))
        shutil.copy(os.path.join(repo_root, "justfile"), work)
        env = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@e", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@e")

        def git(*args):
            return subprocess.run(["git", *args], cwd=work, env=env, capture_output=True, text=True, check=True).stdout.strip()

        git("init", "-q", "-b", "release-branch")
        git("remote", "add", "origin", os.path.join(self.tmp.name, "missing.git"))
        for name in ("package.json", "package-lock.json", "src/manifest.json"):
            with open(os.path.join(work, name), "w") as file:
                file.write('{"version": "0.0.1"}')
        git("add", "-A")
        git("commit", "-q", "-m", "base")
        with open(os.path.join(work, "package.json"), "w") as file:
            file.write('{"version": "0.0.2"}')
        done = subprocess.run(["just", "release_commit_push"], cwd=work, env=env, capture_output=True, text=True, timeout=60)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("bump commit is local", done.stderr)
        self.assertIn("just release_publish", done.stderr)
        self.assertEqual(git("log", "-1", "--format=%s"), "chore(release): bump version to 0.0.2")
        again = subprocess.run(["just", "release_commit_push"], cwd=work, env=env, capture_output=True, text=True, timeout=60)
        self.assertIn("bump commit is local", again.stderr)
        self.assertEqual(git("rev-list", "--count", "HEAD"), "2")

    def beta_work_dir(self, version, update_url=True):
        """A work dir whose npm build is a stub that copies the stamped hashes into dist/, so release_beta runs without esbuild."""
        work = self.release_work_dir(version)
        os.makedirs(os.path.join(work, "node_modules"))
        scripts = {"build": 'mkdir -p dist && cp "$RELEASE_ASSETS_DIR/host_sha256.json" dist/'}
        with open(os.path.join(work, "package.json"), "w") as file:
            file.write(json.dumps({"version": STABLE_PACKAGE_VERSION, "scripts": scripts}))
        gecko = {"update_url": "https://example.invalid/updates.json"} if update_url else {}
        with open(os.path.join(work, "src", "manifest.json"), "w") as file:
            file.write(json.dumps({"version": version, "browser_specific_settings": {"gecko": gecko}}))
        return work

    def test_release_beta_rejects_a_stable_version_and_a_missing_update_url(self):
        stable = self.just("release_beta", cwd=self.beta_work_dir("0.2.0"))
        self.assertNotEqual(stable.returncode, 0)
        self.assertIn("not a beta version", stable.stderr)
        bare = self.just("release_beta", cwd=self.beta_work_dir("0.2.0.3", update_url=False))
        self.assertNotEqual(bare.returncode, 0)
        self.assertIn("no update_url", bare.stderr)
        self.assertFalse(os.path.exists(self.gh_log))

    def test_release_beta_dry_run_skips_signing_and_leaves_package_json_alone(self):
        if shutil.which("npm") is None:
            self.skipTest("npm not found")
        work = self.beta_work_dir("0.2.0.3")
        with open(os.path.join(work, "package.json")) as file:
            before = file.read()
        done = self.just("release_beta", cwd=work, RELEASE_DRY_RUN="1")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("dry run: skipping sign", done.stdout)
        self.assertIn("v0.2.0.3", done.stdout)
        self.assertIn("desertfox-0.2.0.3.xpi", done.stdout)
        self.assertIn("--prerelease", done.stdout)
        self.assertFalse(os.path.exists(os.path.join(work, "web-ext-artifacts")))
        with open(self.gh_log) as file:
            self.assertNotIn("release create", file.read(), "only the auth check ran")
        with open(os.path.join(work, "package.json")) as file:
            self.assertEqual(file.read(), before)

    def test_publish_refuses_a_missing_xpi_outside_a_dry_run(self):
        self.assertEqual(self.just("release_stamp", self.package_version()).returncode, 0)
        done = self.just("release_publish", self.package_version(), os.path.join(self.tmp.name, "none.xpi"))
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("does not exist", done.stderr)
        self.assertFalse(os.path.exists(self.gh_log))

    def test_dry_run_creates_nothing(self):
        done = self.publish(RELEASE_DRY_RUN="1")
        self.assertEqual(done.returncode, 0, done.stderr)
        printed = {word for word in done.stdout.split() if word.startswith(self.assets)}
        missing = sorted(path for path in printed if not os.path.isfile(path))
        self.assertEqual(missing, [], "the dry run names only files it would upload")
        self.assertIn(os.path.join(self.assets, "desertfox-module.tar"), printed)
        self.assertIn("dry run: gh release create", done.stdout)
        self.assertFalse(os.path.exists(self.gh_log))


if __name__ == "__main__":
    unittest.main()
