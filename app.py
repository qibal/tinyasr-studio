"""
TinyASR Studio — Lightweight Windows desktop GUI for dkaraush/tinyasr.

Runs locally using Edge WebView2 (via pywebview) and multi-threaded WebAssembly.
Zero Rust build, zero Electron bundle, offline-capable after model download.
"""

from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import json
import mimetypes
import os
import socket
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# Support both source mode and PyInstaller frozen single-file EXE mode
if getattr(sys, "frozen", False):
    APP_HOME = Path(sys.executable).resolve().parent
    BUNDLE_DIR = Path(getattr(sys, "_MEIPASS", APP_HOME))
else:
    APP_HOME = Path(__file__).resolve().parent
    BUNDLE_DIR = APP_HOME

WEB_DIR = BUNDLE_DIR / "web"
ASSETS_DIR = BUNDLE_DIR / "assets"
ICON_PATH = ASSETS_DIR / "icon.ico"
MODELS_DIR = APP_HOME / "models"
DATA_DIR = APP_HOME / "data"
CONFIG_PATH = DATA_DIR / "config.json"
HISTORY_PATH = DATA_DIR / "history.json"
HF_MODELS_BASE = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/"

ALLOWED_DOWNLOAD_FILES = {
    "silero_vad.onnx",
    "tinypar.tpar",
    "tinylid.bin",
    "id-ms.tzf",
    "en-ru-uk.tzf",
    "ja.tzf",
    "ko.tzf",
    "zh.tzf",
    "ar.tzf",
    "fr-de.tzf",
    "en-es-it-pt.tzf",
    "vi.tzf",
    "th-lo.tzf",
}

MODELS_DIR.mkdir(parents=True, exist_ok=True)
DATA_DIR.mkdir(parents=True, exist_ok=True)

mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/octet-stream", ".gz")
mimetypes.add_type("application/octet-stream", ".tzf")
mimetypes.add_type("application/octet-stream", ".onnx")
mimetypes.add_type("application/octet-stream", ".bin")
mimetypes.add_type("application/octet-stream", ".tpar")

DEFAULT_CONFIG = {
    "on_top": True,
    "mini": False,
    "opacity": 100,
    "hotkey": True,
    "auto_paste": False,
    "show_ts": False,
    "lang": "id",
    "mic_device_id": "",
    "full_size": [840, 600],
    "mini_pos": None,
    "full_pos": None,
}

MINI_WIDTH = 496
MINI_HEIGHT = 72
DEFAULT_FULL_W = 840
DEFAULT_FULL_H = 600
MIN_FULL_W = 620
MIN_FULL_H = 440

# Win32 Constants
user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
kernel32 = ctypes.windll.kernel32

HWND_TOPMOST = -1
HWND_NOTOPMOST = -2
SWP_NOMOVE = 0x0002
SWP_NOSIZE = 0x0001
SWP_NOACTIVATE = 0x0010
SWP_SHOWWINDOW = 0x0040
WM_NCLBUTTONDOWN = 0x00A1
HTCAPTION = 2
HTBOTTOMRIGHT = 17
GWL_EXSTYLE = -20
WS_EX_LAYERED = 0x00080000
LWA_ALPHA = 0x00000002
MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_NOREPEAT = 0x4000
VK_SPACE = 0x20
WM_HOTKEY = 0x0312
INPUT_KEYBOARD = 1
KEYEVENTF_KEYUP = 0x0002
VK_CONTROL = 0x11
VK_V = 0x56
CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002

config_lock = threading.Lock()
history_lock = threading.Lock()
download_state: dict[str, dict] = {}
download_lock = threading.Lock()


def load_config() -> dict:
    with config_lock:
        if CONFIG_PATH.exists():
            try:
                saved = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
                merged = dict(DEFAULT_CONFIG)
                merged.update(saved)
                return merged
            except Exception:
                pass
        return dict(DEFAULT_CONFIG)


def update_config(patch: dict) -> dict:
    with config_lock:
        cfg = dict(DEFAULT_CONFIG)
        if CONFIG_PATH.exists():
            try:
                cfg.update(json.loads(CONFIG_PATH.read_text(encoding="utf-8")))
            except Exception:
                pass
        cfg.update(patch)
        CONFIG_PATH.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
        return cfg


def load_history() -> list:
    with history_lock:
        if HISTORY_PATH.exists():
            try:
                data = json.loads(HISTORY_PATH.read_text(encoding="utf-8"))
                return data if isinstance(data, list) else []
            except Exception:
                pass
        return []


def save_history(items: list) -> None:
    with history_lock:
        HISTORY_PATH.write_text(json.dumps(items[:200], indent=2, ensure_ascii=False), encoding="utf-8")


def list_cached_models() -> list[str]:
    cached = set()
    for p in MODELS_DIR.iterdir():
        if not p.is_file() or p.stat().st_size < 1024:
            continue
        name = p.name[:-3] if p.name.endswith(".gz") else p.name
        cached.add(name)
    return sorted(cached)


def start_model_download(model_file: str) -> None:
    safe_name = os.path.basename(model_file)
    if safe_name not in ALLOWED_DOWNLOAD_FILES:
        raise ValueError("Unsupported model file")
    with download_lock:
        if download_state.get(safe_name, {}).get("status") == "downloading":
            return
        download_state[safe_name] = {"status": "downloading", "pct": 0, "error": ""}

    def _run():
        url = HF_MODELS_BASE + safe_name + ".gz"
        dst = MODELS_DIR / (safe_name + ".gz")
        tmp = MODELS_DIR / (safe_name + ".gz.part")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "TinyASR-Studio/1.0"})
            with urllib.request.urlopen(req, timeout=90) as resp:
                total = int(resp.headers.get("Content-Length") or 0)
                got = 0
                with open(tmp, "wb") as f:
                    while True:
                        chunk = resp.read(131072)
                        if not chunk:
                            break
                        f.write(chunk)
                        got += len(chunk)
                        pct = (got / total * 100.0) if total > 0 else 50.0
                        with download_lock:
                            download_state[safe_name] = {"status": "downloading", "pct": round(pct, 1), "error": ""}
            tmp.replace(dst)
            with download_lock:
                download_state[safe_name] = {"status": "done", "pct": 100, "error": ""}
        except Exception as e:
            if tmp.exists():
                tmp.unlink(missing_ok=True)
            with download_lock:
                download_state[safe_name] = {"status": "error", "pct": 0, "error": str(e)}

    threading.Thread(target=_run, daemon=True).start()


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class StudioHTTPHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def end_headers(self):
        # Required for SharedArrayBuffer + multi-threaded WebAssembly
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
        if self.path.startswith("/api/") or self.path.endswith((".html", ".js", ".css")):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return {}
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def translate_path(self, path):
        clean = urllib.parse.urlparse(path).path
        if clean.startswith("/models/"):
            rel = os.path.basename(urllib.parse.unquote(clean[len("/models/"):]))
            return str(MODELS_DIR / rel)
        if clean == "/" or not clean:
            return str(WEB_DIR / "index.html")
        rel = urllib.parse.unquote(clean.lstrip("/")).replace("/", os.sep)
        candidate = (WEB_DIR / rel).resolve()
        if str(candidate).startswith(str(WEB_DIR.resolve())):
            return str(candidate)
        return str(WEB_DIR / "index.html")

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/config":
            return self._send_json(load_config())
        if parsed.path == "/api/models":
            return self._send_json({"cached": list_cached_models()})
        if parsed.path == "/api/models/progress":
            q = urllib.parse.parse_qs(parsed.query)
            f = os.path.basename((q.get("file") or [""])[0])
            with download_lock:
                st = download_state.get(f, {"status": "idle", "pct": 0, "error": ""})
            return self._send_json(st)
        if parsed.path == "/api/history":
            return self._send_json(load_history())
        return super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        try:
            if parsed.path == "/api/config":
                patch = self._read_json()
                return self._send_json(update_config(patch))
            if parsed.path == "/api/models/download":
                body = self._read_json()
                start_model_download(str(body.get("file") or ""))
                return self._send_json({"ok": True})
            if parsed.path == "/api/history":
                body = self._read_json()
                text = str(body.get("text") or "").strip()
                if not text:
                    return self._send_json(load_history())
                items = load_history()
                entry = {
                    "id": uuid.uuid4().hex[:10],
                    "text": text,
                    "lang": str(body.get("lang") or "id"),
                    "duration": int(body.get("duration") or 0),
                    "source": str(body.get("source") or "mic"),
                    "time": datetime.now().strftime("%Y-%m-%d %H:%M"),
                }
                items.insert(0, entry)
                save_history(items)
                return self._send_json(items)
        except Exception as e:
            return self._send_json({"error": str(e)}, code=400)
        return self._send_json({"error": "Not found"}, code=404)

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/history":
            q = urllib.parse.parse_qs(parsed.query)
            item_id = (q.get("id") or [""])[0]
            if item_id:
                items = [x for x in load_history() if x.get("id") != item_id]
                save_history(items)
                return self._send_json(items)
            save_history([])
            return self._send_json([])
        return self._send_json({"error": "Not found"}, code=404)


# ==================== WIN32 CLIPBOARD & SENDINPUT ====================
# Explicit 64-bit signatures prevent pointer truncation / access violations on Win64
kernel32.GlobalAlloc.argtypes = [wt.UINT, ctypes.c_size_t]
kernel32.GlobalAlloc.restype = wt.HGLOBAL
kernel32.GlobalLock.argtypes = [wt.HGLOBAL]
kernel32.GlobalLock.restype = ctypes.c_void_p
kernel32.GlobalUnlock.argtypes = [wt.HGLOBAL]
kernel32.GlobalUnlock.restype = wt.BOOL
kernel32.GlobalFree.argtypes = [wt.HGLOBAL]
kernel32.GlobalFree.restype = wt.HGLOBAL

user32.OpenClipboard.argtypes = [wt.HWND]
user32.OpenClipboard.restype = wt.BOOL
user32.EmptyClipboard.argtypes = []
user32.EmptyClipboard.restype = wt.BOOL
user32.SetClipboardData.argtypes = [wt.UINT, wt.HANDLE]
user32.SetClipboardData.restype = wt.HANDLE
user32.CloseClipboard.argtypes = []
user32.CloseClipboard.restype = wt.BOOL


def set_clipboard_text(text: str) -> None:
    opened = False
    for _ in range(5):
        if user32.OpenClipboard(None):
            opened = True
            break
        time.sleep(0.03)
    if not opened:
        raise RuntimeError("Clipboard is busy")
    try:
        user32.EmptyClipboard()
        encoded = (text + "\0").encode("utf-16-le")
        hmem = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(encoded))
        if not hmem:
            raise MemoryError("GlobalAlloc failed")
        ptr = kernel32.GlobalLock(hmem)
        if not ptr:
            kernel32.GlobalFree(hmem)
            raise MemoryError("GlobalLock failed")
        try:
            ctypes.memmove(ptr, encoded, len(encoded))
        finally:
            kernel32.GlobalUnlock(hmem)
        if not user32.SetClipboardData(CF_UNICODETEXT, hmem):
            kernel32.GlobalFree(hmem)
            raise RuntimeError("SetClipboardData failed")
    finally:
        user32.CloseClipboard()


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wt.WORD),
        ("wScan", wt.WORD),
        ("dwFlags", wt.DWORD),
        ("time", wt.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class INPUT_UNION(ctypes.Union):
    _fields_ = [("ki", KEYBDINPUT), ("pad", ctypes.c_ubyte * 32)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wt.DWORD), ("u", INPUT_UNION)]


def send_ctrl_v() -> None:
    seq = [
        (VK_CONTROL, 0),
        (VK_V, 0),
        (VK_V, KEYEVENTF_KEYUP),
        (VK_CONTROL, KEYEVENTF_KEYUP),
    ]
    arr = (INPUT * len(seq))()
    for i, (vk, flags) in enumerate(seq):
        arr[i].type = INPUT_KEYBOARD
        arr[i].u.ki.wVk = vk
        arr[i].u.ki.dwFlags = flags
    user32.SendInput(len(seq), ctypes.byref(arr), ctypes.sizeof(INPUT))


def apply_rounded_region(hwnd: int, w: int, h: int, radius: int) -> None:
    if not hwnd or w <= 0 or h <= 0:
        return
    try:
        rgn = gdi32.CreateRoundRectRgn(0, 0, w + 1, h + 1, radius * 2, radius * 2)
        user32.SetWindowRgn(hwnd, rgn, True)
    except Exception:
        pass


# ==================== DESKTOP BRIDGE API ====================
class DesktopAPI:
    def __init__(self, state_ref: dict):
        self.s = state_ref

    def _hwnd(self) -> int:
        win = self.s.get("window")
        if not win:
            return 0
        try:
            native = win.native
            if native is not None and hasattr(native, "Handle"):
                return int(native.Handle.ToInt64())
        except Exception:
            pass
        return int(user32.FindWindowW(None, "TinyASR Studio") or 0)

    def _ui_invoke(self, fn):
        win = self.s.get("window")
        if not win or getattr(win, "native", None) is None:
            fn()
            return
        native = win.native
        try:
            from System import Action
            if native.InvokeRequired:
                native.BeginInvoke(Action(fn))
            else:
                fn()
        except Exception:
            fn()

    def _cursor_lparam(self) -> int:
        pt = wt.POINT()
        user32.GetCursorPos(ctypes.byref(pt))
        return ((pt.y & 0xFFFF) << 16) | (pt.x & 0xFFFF)

    def start_drag(self):
        def _do():
            hwnd = self._hwnd()
            if hwnd:
                user32.ReleaseCapture()
                user32.SendMessageW(hwnd, WM_NCLBUTTONDOWN, HTCAPTION, self._cursor_lparam())
        self._ui_invoke(_do)
        return True

    def start_resize(self):
        def _do():
            hwnd = self._hwnd()
            if hwnd:
                user32.ReleaseCapture()
                user32.SendMessageW(hwnd, WM_NCLBUTTONDOWN, HTBOTTOMRIGHT, self._cursor_lparam())
        self._ui_invoke(_do)
        return True

    def set_on_top(self, on_top: bool):
        on_top = bool(on_top)

        def _do():
            hwnd = self._hwnd()
            if hwnd:
                user32.SetWindowPos(
                    hwnd,
                    HWND_TOPMOST if on_top else HWND_NOTOPMOST,
                    0, 0, 0, 0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                )
            win = self.s.get("window")
            if win:
                try:
                    win.on_top = on_top
                except Exception:
                    pass

        self._ui_invoke(_do)
        update_config({"on_top": on_top})
        return True

    def set_opacity(self, alpha: float):
        alpha = max(0.65, min(1.0, float(alpha)))

        def _do():
            hwnd = self._hwnd()
            if not hwnd:
                return
            ex = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
            if not (ex & WS_EX_LAYERED):
                user32.SetWindowLongW(hwnd, GWL_EXSTYLE, ex | WS_EX_LAYERED)
            user32.SetLayeredWindowAttributes(hwnd, 0, int(alpha * 255), LWA_ALPHA)

        self._ui_invoke(_do)
        return True

    def set_mode(self, mode: str):
        win = self.s.get("window")
        if not win:
            return False
        is_mini = mode == "mini"
        cfg = load_config()

        def _do():
            hwnd = self._hwnd()
            rect = wt.RECT()
            if hwnd:
                user32.GetWindowRect(hwnd, ctypes.byref(rect))
                cur_w = rect.right - rect.left
                cur_h = rect.bottom - rect.top
                if is_mini and cur_w >= MIN_FULL_W:
                    update_config({"full_size": [cur_w, cur_h], "full_pos": [rect.left, rect.top]})
                elif not is_mini and cur_w <= MINI_WIDTH + 60:
                    update_config({"mini_pos": [rect.left, rect.top]})

            scr_w = user32.GetSystemMetrics(0)
            scr_h = user32.GetSystemMetrics(1)
            if is_mini:
                w, h = MINI_WIDTH, MINI_HEIGHT
                pos = cfg.get("mini_pos")
                if pos and len(pos) == 2:
                    x, y = int(pos[0]), int(pos[1])
                else:
                    x, y = scr_w - w - 28, 36
                x = max(8, min(scr_w - w - 8, x))
                y = max(8, min(scr_h - h - 48, y))
                if hwnd:
                    user32.SetWindowPos(hwnd, 0, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW)
                    apply_rounded_region(hwnd, w, h, 18)
                self.s["current_mode"] = "mini"
            else:
                size = cfg.get("full_size") or [DEFAULT_FULL_W, DEFAULT_FULL_H]
                w = max(MIN_FULL_W, int(size[0]))
                h = max(MIN_FULL_H, int(size[1]))
                pos = cfg.get("full_pos")
                if pos and len(pos) == 2:
                    x, y = int(pos[0]), int(pos[1])
                else:
                    x, y = (scr_w - w) // 2, (scr_h - h) // 2
                x = max(8, min(scr_w - w - 8, x))
                y = max(8, min(scr_h - h - 48, y))
                if hwnd:
                    user32.SetWindowPos(hwnd, 0, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW)
                    apply_rounded_region(hwnd, w, h, 12)
                self.s["current_mode"] = "full"

        self._ui_invoke(_do)
        update_config({"mini": is_mini})
        return True

    def set_hotkey(self, enabled: bool):
        self.s["hotkey_enabled"] = bool(enabled)
        update_config({"hotkey": bool(enabled)})
        return True

    def copy_text(self, text: str):
        set_clipboard_text(str(text or ""))
        return True

    def auto_paste(self, text: str):
        clean = str(text or "").strip()
        if not clean:
            return {"ok": False}
        set_clipboard_text(clean)
        target = self.s.get("last_external_hwnd") or 0
        own = self._hwnd()
        if target and target != own and user32.IsWindow(target):
            try:
                user32.SetForegroundWindow(target)
                time.sleep(0.14)
                send_ctrl_v()
                return {"ok": True}
            except Exception:
                return {"ok": False}
        return {"ok": False}

    def minimize_window(self):
        def _do():
            win = self.s.get("window")
            if win:
                win.minimize()
        self._ui_invoke(_do)
        return True

    def close_window(self):
        def _do():
            win = self.s.get("window")
            if win:
                win.destroy()
        self._ui_invoke(_do)
        return True


def start_foreground_tracker(state_ref: dict, api: DesktopAPI) -> None:
    def _loop():
        while not state_ref.get("stop"):
            try:
                fg = user32.GetForegroundWindow()
                own = api._hwnd()
                if fg and own and fg != own:
                    state_ref["last_external_hwnd"] = fg
            except Exception:
                pass
            time.sleep(0.35)
    threading.Thread(target=_loop, daemon=True).start()


def start_hotkey_listener(state_ref: dict) -> None:
    def _loop():
        ok = user32.RegisterHotKey(None, 1, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_SPACE)
        if not ok:
            return
        msg = wt.MSG()
        try:
            while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                if msg.message == WM_HOTKEY and msg.wParam == 1:
                    if state_ref.get("hotkey_enabled", True):
                        win = state_ref.get("window")
                        if win:
                            try:
                                win.evaluate_js("window.__hotkeyToggle && window.__hotkeyToggle()")
                            except Exception:
                                pass
        finally:
            user32.UnregisterHotKey(None, 1)

    t = threading.Thread(target=_loop, daemon=True)
    state_ref["hotkey_thread"] = t
    t.start()


def attach_webview2_permissions_and_resize(window, state_ref: dict, cfg: dict, api: DesktopAPI) -> None:
    """Auto-allow microphone in Edge WebView2 and maintain rounded corners on resize."""
    def _setup():
        try:
            native = window.native
            if native is None:
                return
            hwnd = int(native.Handle.ToInt64())

            def _on_resize(sender, args):
                try:
                    w = int(native.Width)
                    h = int(native.Height)
                    rad = 18 if state_ref.get("current_mode") == "mini" else 12
                    apply_rounded_region(hwnd, w, h, rad)
                except Exception:
                    pass

            native.Resize += _on_resize
            rad0 = 18 if cfg.get("mini") else 12
            apply_rounded_region(hwnd, int(native.Width), int(native.Height), rad0)

            # Apply custom window & taskbar icon
            if ICON_PATH.exists():
                try:
                    from System.Drawing import Icon as DrawingIcon
                    native.Icon = DrawingIcon(str(ICON_PATH))
                except Exception:
                    pass
                try:
                    IMAGE_ICON = 1
                    LR_LOADFROMFILE = 0x0010
                    WM_SETICON = 0x0080
                    ICON_SMALL = 0
                    ICON_BIG = 1
                    hicon_big = user32.LoadImageW(None, str(ICON_PATH), IMAGE_ICON, 48, 48, LR_LOADFROMFILE)
                    hicon_sml = user32.LoadImageW(None, str(ICON_PATH), IMAGE_ICON, 16, 16, LR_LOADFROMFILE)
                    if hicon_big:
                        user32.SendMessageW(hwnd, WM_SETICON, ICON_BIG, hicon_big)
                    if hicon_sml:
                        user32.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, hicon_sml)
                except Exception:
                    pass

            api.set_on_top(cfg.get("on_top", True))
            if int(cfg.get("opacity", 100)) < 100:
                api.set_opacity(int(cfg.get("opacity", 100)) / 100.0)

            def _attach_core(wv):
                if wv is None or getattr(wv, "CoreWebView2", None) is None:
                    return False
                core = wv.CoreWebView2
                from Microsoft.Web.WebView2.Core import CoreWebView2PermissionKind, CoreWebView2PermissionState

                def _on_perm(sender, args):
                    try:
                        if args.PermissionKind == CoreWebView2PermissionKind.Microphone:
                            args.State = CoreWebView2PermissionState.Allow
                    except Exception:
                        pass

                core.PermissionRequested += _on_perm
                return True

            def _find_webview(ctrl):
                try:
                    tname = str(type(ctrl))
                    if "WebView" in tname or hasattr(ctrl, "CoreWebView2"):
                        return ctrl
                    for c in getattr(ctrl, "Controls", []):
                        found = _find_webview(c)
                        if found is not None:
                            return found
                except Exception:
                    pass
                return None

            def _try_bind(attempts=0):
                try:
                    wv_ctrl = _find_webview(native)
                    if wv_ctrl is None:
                        if attempts < 25:
                            threading.Timer(0.25, lambda: api._ui_invoke(lambda: _try_bind(attempts + 1))).start()
                        return
                    if not _attach_core(wv_ctrl) and attempts < 25:
                        threading.Timer(0.25, lambda: api._ui_invoke(lambda: _try_bind(attempts + 1))).start()
                except Exception:
                    pass

            _try_bind()
        except Exception:
            pass

    threading.Timer(0.2, lambda: api._ui_invoke(_setup)).start()


def main() -> int:
    import webview

    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            user32.SetProcessDPIAware()
        except Exception:
            pass

    cfg = load_config()
    port = find_free_port()
    server = ThreadingHTTPServer(("127.0.0.1", port), StudioHTTPHandler)
    srv_thread = threading.Thread(target=server.serve_forever, daemon=True)
    srv_thread.start()

    state_ref = {
        "window": None,
        "stop": False,
        "hotkey_enabled": cfg.get("hotkey", True),
        "last_external_hwnd": 0,
        "current_mode": "mini" if cfg.get("mini") else "full",
    }
    api = DesktopAPI(state_ref)

    scr_w = user32.GetSystemMetrics(0)
    scr_h = user32.GetSystemMetrics(1)
    if cfg.get("mini"):
        w, h = MINI_WIDTH, MINI_HEIGHT
        pos = cfg.get("mini_pos")
        x, y = (int(pos[0]), int(pos[1])) if pos else (scr_w - w - 28, 36)
    else:
        size = cfg.get("full_size") or [DEFAULT_FULL_W, DEFAULT_FULL_H]
        w = max(MIN_FULL_W, int(size[0]))
        h = max(MIN_FULL_H, int(size[1]))
        pos = cfg.get("full_pos")
        x, y = (int(pos[0]), int(pos[1])) if pos else ((scr_w - w) // 2, (scr_h - h) // 2)

    url = f"http://127.0.0.1:{port}/"
    window = webview.create_window(
        "TinyASR Studio",
        url=url,
        js_api=api,
        width=w,
        height=h,
        x=max(0, x),
        y=max(0, y),
        min_size=(MINI_WIDTH, MINI_HEIGHT),
        resizable=True,
        frameless=True,
        easy_drag=False,
        on_top=bool(cfg.get("on_top", True)),
        background_color="#0f1117",
    )
    state_ref["window"] = window

    def _on_shown():
        attach_webview2_permissions_and_resize(window, state_ref, cfg, api)
        start_foreground_tracker(state_ref, api)
        start_hotkey_listener(state_ref)

    window.events.shown += _on_shown

    debug_mode = "--debug" in sys.argv
    try:
        webview.start(gui="edgechromium", debug=debug_mode)
    finally:
        state_ref["stop"] = True
        try:
            server.shutdown()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
