#!/usr/bin/env python3
"""
Computer Use Demo — macOS
=========================
Lets Claude control your macOS desktop: take screenshots, move the mouse,
click, drag, scroll, and type — all via the Anthropic API Computer Use tool.

Requires:
  - ANTHROPIC_API_KEY env var
  - macOS Accessibility permission for Terminal (or whichever app runs this)

Usage:
  python3 computer_use_demo.py "Find the latest news about Apple and summarize it"
  python3 computer_use_demo.py --interactive
"""

import base64
import ctypes
import ctypes.util
import json
import os
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request


# ---------------------------------------------------------------------------
# Framework loading (all via ctypes — no pip packages needed)
# ---------------------------------------------------------------------------

_cg = ctypes.cdll.LoadLibrary(
    "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics"
)
_io = ctypes.cdll.LoadLibrary(
    "/System/Library/Frameworks/ImageIO.framework/ImageIO"
)
_cf = ctypes.cdll.LoadLibrary(
    "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation"
)

# CGPoint
class CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]

# Event types
kCGEventLeftMouseDown = 1
kCGEventLeftMouseUp = 2
kCGEventRightMouseDown = 3
kCGEventRightMouseUp = 4
kCGEventMouseMoved = 5
kCGEventLeftMouseDragged = 6
kCGEventScrollWheel = 22
kCGEventOtherMouseDown = 25
kCGEventOtherMouseUp = 26
kCGEventKeyDown = 10
kCGEventKeyUp = 11
kCGEventFlagsChanged = 12

# Mouse buttons
kCGMouseButtonLeft = 0
kCGMouseButtonRight = 1
kCGMouseButtonCenter = 2

# Event source
kCGHIDEventTap = 0
kCGSessionEventTap = 1

# Scroll phases
kCGScrollPhaseBegan = 1
kCGScrollPhaseChanged = 2
kCGScrollPhaseEnded = 4


def _cgevent_create_mouse_event(source, event_type, x, y, button):
    _cg.CGEventCreateMouseEvent.argtypes = [
        ctypes.c_void_p, ctypes.c_uint32, CGPoint, ctypes.c_int32,
    ]
    _cg.CGEventCreateMouseEvent.restype = ctypes.c_void_p
    return _cg.CGEventCreateMouseEvent(source, event_type, CGPoint(x, y), button)


def _cgevent_create_scroll_event(source, units, wheel_count, wheel1, wheel2):
    _cg.CGEventCreateScrollWheelEvent.argtypes = [
        ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32,
        ctypes.c_int32, ctypes.c_int32,
    ]
    _cg.CGEventCreateScrollWheelEvent.restype = ctypes.c_void_p
    return _cg.CGEventCreateScrollWheelEvent(
        source, units, wheel_count, wheel1, wheel2
    )


def _cgevent_create_keyboard_event(source, keycode, keydown):
    _cg.CGEventCreateKeyboardEvent.argtypes = [
        ctypes.c_void_p, ctypes.c_uint16, ctypes.c_bool,
    ]
    _cg.CGEventCreateKeyboardEvent.restype = ctypes.c_void_p
    return _cg.CGEventCreateKeyboardEvent(source, keycode, keydown)


def _cgevent_post(event, location):
    _cg.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
    _cg.CGEventPost.restype = None
    _cg.CGEventPost(location, event)


def _cgevent_set_integer_value_field(event, field, value):
    _cg.CGEventSetIntegerValueField.argtypes = [
        ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int64,
    ]
    _cg.CGEventSetIntegerValueField.restype = None
    _cg.CGEventSetIntegerValueField(event, field, value)


def _cgevent_get_location(event):
    _cg.CGEventGetLocation.argtypes = [ctypes.c_void_p]
    _cg.CGEventGetLocation.restype = CGPoint
    return _cg.CGEventGetLocation(event)


# Scroll event unit constants (pixels)
kCGScrollEventUnitPixel = 1
# Integer value field for scroll phase
kCGScrollWheelEventIsContinuous = 88  # sets phase
kCGScrollWheelEventDeltaAxis1 = 11
kCGScrollWheelEventDeltaAxis2 = 12
kCGScrollWheelEventPointDeltaAxis1 = 96
kCGScrollWheelEventPointDeltaAxis2 = 97


# ---------------------------------------------------------------------------
# Screen capture via CoreGraphics + ImageIO (primary method)
# ---------------------------------------------------------------------------

def _cfstring(s: str) -> ctypes.c_void_p:
    """Create a CFString from a Python string."""
    _cf.CFStringCreateWithCString.argtypes = [
        ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32,
    ]
    _cf.CFStringCreateWithCString.restype = ctypes.c_void_p
    return _cf.CFStringCreateWithCString(None, s.encode("utf-8"), 0x08000100)


def _cfrelease(cf):
    """Safely release a CoreFoundation object."""
    _cf.CFRelease.argtypes = [ctypes.c_void_p]
    _cf.CFRelease.restype = None
    if cf:
        _cf.CFRelease(cf)


def _take_screenshot_cg() -> bytes:
    """
    Capture primary display using CGDisplayCreateImage + ImageIO.
    Returns raw PNG bytes, or raises an exception on failure.
    """
    # CGMainDisplayID() -> uint32
    _cg.CGMainDisplayID.restype = ctypes.c_uint32
    display_id = _cg.CGMainDisplayID()

    # CGDisplayCreateImage(displayID) -> CGImageRef
    _cg.CGDisplayCreateImage.argtypes = [ctypes.c_uint32]
    _cg.CGDisplayCreateImage.restype = ctypes.c_void_p
    image = _cg.CGDisplayCreateImage(display_id)
    if not image:
        raise RuntimeError("CGDisplayCreateImage returned NULL")

    try:
        # Create CFMutableData to hold the PNG
        _cf.CFDataCreateMutable.argtypes = [ctypes.c_void_p, ctypes.c_longlong]
        _cf.CFDataCreateMutable.restype = ctypes.c_void_p
        data = _cf.CFDataCreateMutable(None, 0)
        if not data:
            raise RuntimeError("CFDataCreateMutable returned NULL")

        # Create PNG type string
        png_type = _cfstring("public.png")

        # CGImageDestinationCreateWithData(data, type, count, options)
        _io.CGImageDestinationCreateWithData.argtypes = [
            ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p,
        ]
        _io.CGImageDestinationCreateWithData.restype = ctypes.c_void_p
        dest = _io.CGImageDestinationCreateWithData(data, png_type, 1, None)
        if not dest:
            raise RuntimeError("CGImageDestinationCreateWithData returned NULL")

        try:
            # CGImageDestinationAddImage(dest, image, properties)
            _io.CGImageDestinationAddImage.argtypes = [
                ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
            ]
            _io.CGImageDestinationAddImage.restype = None
            _io.CGImageDestinationAddImage(dest, image, None)

            # CGImageDestinationFinalize(dest) -> bool
            _io.CGImageDestinationFinalize.argtypes = [ctypes.c_void_p]
            _io.CGImageDestinationFinalize.restype = ctypes.c_bool
            ok = _io.CGImageDestinationFinalize(dest)
            if not ok:
                raise RuntimeError("CGImageDestinationFinalize failed")

            # Copy PNG bytes out of CFData before any CFRelease
            _cf.CFDataGetLength.argtypes = [ctypes.c_void_p]
            _cf.CFDataGetLength.restype = ctypes.c_longlong
            length = _cf.CFDataGetLength(data)

            _cf.CFDataGetBytePtr.argtypes = [ctypes.c_void_p]
            _cf.CFDataGetBytePtr.restype = ctypes.c_void_p
            ptr = _cf.CFDataGetBytePtr(data)

            if length <= 0:
                raise RuntimeError("PNG data is empty")

            buf = (ctypes.c_ubyte * length).from_address(ptr)
            png_bytes = bytes(buf)  # copy before releasing
            return png_bytes

        finally:
            _cfrelease(dest)
            _cfrelease(png_type)
            _cfrelease(data)
    finally:
        _cfrelease(image)


def take_screenshot():
    """Capture primary display, return (base64_png, width, height)."""
    # Primary method: CoreGraphics + ImageIO
    try:
        data = _take_screenshot_cg()
    except Exception as e:
        # Fallback: screencapture CLI tool
        tmp = tempfile.mktemp(suffix=".png")
        try:
            subprocess.run(
                ["screencapture", "-x", "-t", "png", tmp],
                check=True, timeout=10,
            )
            with open(tmp, "rb") as f:
                data = f.read()
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)

    encoded = base64.standard_b64encode(data).decode("ascii")
    # Get dimensions from PNG IHDR chunk (offset 16: width(4) height(4))
    if len(data) > 24:
        w, h = struct.unpack(">II", data[16:24])
        return encoded, w, h
    return encoded, 0, 0


def get_screen_size():
    """Return (width, height) of the primary display."""
    _, w, h = take_screenshot()
    if w and h:
        return w, h
    # Fallback via system_profiler
    try:
        result = subprocess.run(
            ["system_profiler", "SPDisplaysDataType"],
            capture_output=True, text=True, timeout=10,
        )
        for line in result.stdout.split("\n"):
            if "Resolution" in line:
                parts = line.split(":")[1].strip().split("x")
                return int(parts[0].strip()), int(parts[1].strip())
    except Exception:
        pass
    return 1920, 1080


def get_cursor_position():
    """Return (x, y) of current mouse position (CoreGraphics coords)."""
    # Create a null event just to query cursor position
    evt = _cgevent_create_mouse_event(None, kCGEventMouseMoved, 0, 0, 0)
    pt = _cgevent_get_location(evt)
    _cfrelease(evt)
    return int(pt.x), int(pt.y)


# ---------------------------------------------------------------------------
# Mouse & Keyboard actions via CoreGraphics
# ---------------------------------------------------------------------------

# Apple keycode map (macOS — ADB/PS2 codes for special keys)
APPLE_KEYCODE = {
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7,
    "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15,
    "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22,
    "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29,
    "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
    "return": 36, "enter": 36,
    "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42,
    ",": 43, "/": 44, "n": 45, "m": 46, ".": 47,
    "tab": 48, "space": 49, "`": 50,
    "delete": 51, "backspace": 51,
    "escape": 53, "esc": 53,
    "command": 55, "cmd": 55,
    "shift": 56,
    "caps_lock": 57,
    "option": 58, "alt": 58,
    "control": 59, "ctrl": 59,
    "right_shift": 60,
    "right_option": 61, "right_alt": 61,
    "right_control": 62, "right_ctrl": 62,
    "fn": 63, "function": 63,
    "f17": 64, "f18": 79, "f19": 80,
    "f5": 96, "f6": 97, "f7": 98, "f3": 99,
    "f8": 100, "f9": 101, "f11": 103,
    "f13": 105, "f16": 106, "f14": 107,
    "f10": 109, "f12": 111,
    "f15": 113,
    "help": 114, "home": 115,
    "page_up": 116, "page_down": 121,
    "forward_delete": 117,
    "end": 119,
    "left": 123, "right": 124, "down": 125, "up": 126,
}


def _keycode_for(key: str) -> int:
    """Convert a key string to an Apple keycode."""
    k = key.lower()
    if k in APPLE_KEYCODE:
        return APPLE_KEYCODE[k]
    # Single characters: use CGEventCreateKeyboardEvent with the key's virtual code
    # For printable ASCII, we can use a simple mapping
    if len(k) == 1:
        # Try using the character-based approach via osascript fallback
        raise KeyError(f"No keycode for '{key}' — will use osascript fallback")
    raise KeyError(f"Unknown key: '{key}'")


def mouse_move(x: int, y: int):
    """Move mouse to absolute position."""
    _cgevent_post(
        _cgevent_create_mouse_event(None, kCGEventMouseMoved, x, y, 0),
        kCGHIDEventTap,
    )
    time.sleep(0.02)


def mouse_down(button: int, x: int = None, y: int = None):
    """Press mouse button at position."""
    if button == kCGMouseButtonLeft:
        event_type = kCGEventLeftMouseDown
    elif button == kCGMouseButtonRight:
        event_type = kCGEventRightMouseDown
    else:
        event_type = kCGEventOtherMouseDown

    if x is not None and y is not None:
        mouse_move(x, y)

    px, py = get_cursor_position()
    _cgevent_post(
        _cgevent_create_mouse_event(None, event_type, px, py, button),
        kCGHIDEventTap,
    )


def mouse_up(button: int, x: int = None, y: int = None):
    """Release mouse button at position."""
    if button == kCGMouseButtonLeft:
        event_type = kCGEventLeftMouseUp
    elif button == kCGMouseButtonRight:
        event_type = kCGEventRightMouseUp
    else:
        event_type = kCGEventOtherMouseUp

    if x is not None and y is not None:
        mouse_move(x, y)

    px, py = get_cursor_position()
    _cgevent_post(
        _cgevent_create_mouse_event(None, event_type, px, py, button),
        kCGHIDEventTap,
    )


def click(button: int, x: int, y: int):
    """Click at position."""
    mouse_move(x, y)
    time.sleep(0.03)
    mouse_down(button)
    time.sleep(0.03)
    mouse_up(button)
    time.sleep(0.03)


def double_click(x: int, y: int):
    """Double-click at position."""
    click(kCGMouseButtonLeft, x, y)
    time.sleep(0.05)
    # Second click uses kCGEventLeftMouseDown with clickCount=2
    mouse_move(x, y)
    time.sleep(0.02)
    evt_down = _cgevent_create_mouse_event(
        None, kCGEventLeftMouseDown, x, y, kCGMouseButtonLeft
    )
    _cgevent_set_integer_value_field(evt_down, 1, 2)  # kCGMouseEventClickCount=1
    _cgevent_post(evt_down, kCGHIDEventTap)
    _cfrelease(evt_down)
    time.sleep(0.03)
    evt_up = _cgevent_create_mouse_event(
        None, kCGEventLeftMouseUp, x, y, kCGMouseButtonLeft
    )
    _cgevent_set_integer_value_field(evt_up, 1, 2)
    _cgevent_post(evt_up, kCGHIDEventTap)
    _cfrelease(evt_up)


def left_click_drag(start_x: int, start_y: int, end_x: int, end_y: int):
    """Click and drag from start to end."""
    mouse_move(start_x, start_y)
    time.sleep(0.03)
    _cgevent_post(
        _cgevent_create_mouse_event(
            None, kCGEventLeftMouseDown, start_x, start_y, kCGMouseButtonLeft
        ),
        kCGHIDEventTap,
    )
    time.sleep(0.03)
    # Dragged events via CGEventCreateMouseEvent with LeftMouseDragged type
    steps = 20
    for i in range(1, steps + 1):
        cx = start_x + (end_x - start_x) * i // steps
        cy = start_y + (end_y - start_y) * i // steps
        _cgevent_post(
            _cgevent_create_mouse_event(
                None, kCGEventLeftMouseDragged, cx, cy, kCGMouseButtonLeft
            ),
            kCGHIDEventTap,
        )
        time.sleep(0.005)
    time.sleep(0.03)
    _cgevent_post(
        _cgevent_create_mouse_event(
            None, kCGEventLeftMouseUp, end_x, end_y, kCGMouseButtonLeft
        ),
        kCGHIDEventTap,
    )


def scroll(x: int, y: int, scroll_x: int, scroll_y: int):
    """Scroll at position."""
    mouse_move(x, y)
    time.sleep(0.02)
    # Smooth scroll: send phase-began, changed, ended
    for phase in (kCGScrollPhaseBegan, kCGScrollPhaseChanged, kCGScrollPhaseEnded):
        evt = _cgevent_create_scroll_event(
            None, kCGScrollEventUnitPixel, 2, scroll_y, scroll_x
        )
        _cgevent_set_integer_value_field(evt, kCGScrollWheelEventIsContinuous, phase)
        # Pixel-based deltas
        _cgevent_set_integer_value_field(
            evt, kCGScrollWheelEventPointDeltaAxis1, scroll_y
        )
        _cgevent_set_integer_value_field(
            evt, kCGScrollWheelEventPointDeltaAxis2, scroll_x
        )
        _cgevent_post(evt, kCGHIDEventTap)
        _cfrelease(evt)
        if phase == kCGScrollPhaseBegan:
            time.sleep(0.01)


def key_down(keycode: int):
    """Press a key."""
    _cgevent_post(
        _cgevent_create_keyboard_event(None, keycode, True),
        kCGHIDEventTap,
    )


def key_up(keycode: int):
    """Release a key."""
    _cgevent_post(
        _cgevent_create_keyboard_event(None, keycode, False),
        kCGHIDEventTap,
    )


def press_key(keycode: int):
    """Press and release a single key."""
    key_down(keycode)
    time.sleep(0.02)
    key_up(keycode)
    time.sleep(0.02)


def press_key_combo(keycodes: list):
    """Press a key combination (e.g., cmd+c)."""
    for kc in keycodes:
        key_down(kc)
        time.sleep(0.02)
    for kc in reversed(keycodes):
        key_up(kc)
        time.sleep(0.02)


def type_text(text: str):
    """Type text using AppleScript (handles unicode properly)."""
    # Break into lines — AppleScript keystroke can't handle newlines
    for line in text.split("\n"):
        if not line:
            # Empty line: simulate pressing return
            script = 'tell application "System Events" to keystroke return'
            subprocess.run(["osascript", "-e", script], timeout=5)
            continue
        # Escape for AppleScript string: backslash + double-quote
        escaped = line.replace("\\", "\\\\").replace('"', '\\"')
        script = f'tell application "System Events" to keystroke "{escaped}"'
        subprocess.run(["osascript", "-e", script], timeout=5)
        time.sleep(0.05)


def press_keys_via_applescript(keys: list):
    """Press key combination via AppleScript (reliable for complex combos)."""
    # Build key down / key up sequence
    script_lines = ['tell application "System Events"']
    for k in keys:
        script_lines.append(f'    key down "{k}"')
    # Small delay between press and release
    for k in reversed(keys):
        script_lines.append(f'    key up "{k}"')
    script_lines.append("end tell")
    script = "\n".join(script_lines)
    subprocess.run(["osascript", "-e", script], timeout=5)


# ---------------------------------------------------------------------------
# Anthropic API client (stdlib urllib — no SDK needed)
# ---------------------------------------------------------------------------

API_KEY = os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN", "")
API_BASE = os.environ.get("ANTHROPIC_BASE_URL", "https://api.anthropic.com").rstrip("/")
ANTHROPIC_VERSION = "2023-06-01"
BETA_HEADER = "computer-use-2025-03-01"  # computer use beta header


def _api_request(method: str, path: str, body: dict = None) -> dict:
    """Make a request to the Anthropic API."""
    url = f"{API_BASE}{path}"
    data = json.dumps(body).encode("utf-8") if body else None

    headers = {
        "x-api-key": API_KEY,
        "anthropic-version": ANTHROPIC_VERSION,
        "anthropic-beta": BETA_HEADER,
        "content-type": "application/json",
    }

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return json.loads(resp.read())
    except urllib.error.HTTPError as e:
        err_body = e.read().decode()
        print(f"\nAPI Error {e.code}: {err_body}")
        raise


def messages_create(model, max_tokens, system, messages, tools):
    """POST /v1/messages — non-streaming for simplicity."""
    body = {
        "model": model,
        "max_tokens": max_tokens,
        "messages": messages,
    }
    if system:
        body["system"] = system
    if tools:
        body["tools"] = tools

    return _api_request("POST", "/v1/messages", body)


# ---------------------------------------------------------------------------
# Computer Use tool definition
# ---------------------------------------------------------------------------

def build_computer_tool(display_width: int, display_height: int) -> dict:
    return {
        "type": "computer_20250124",
        "name": "computer",
        "display_width_px": display_width,
        "display_height_px": display_height,
        "display_number": 0,
    }


# ---------------------------------------------------------------------------
# Action dispatcher
# ---------------------------------------------------------------------------

def execute_computer_action(action: dict, display_width: int, display_height: int):
    """Execute a single computer use action. Returns result string + optional screenshot."""
    action_type = action.get("action", "")

    if action_type == "screenshot":
        b64, w, h = take_screenshot()
        return {"type": "screenshot_result", "base64": b64, "width": w, "height": h}

    elif action_type == "mouse_move":
        x, y = action["coordinate"]
        mouse_move(x, y)
        return {"type": "action_result", "text": f"Moved mouse to ({x}, {y})"}

    elif action_type == "left_click":
        coord = action.get("coordinate")
        if coord:
            x, y = coord
            click(kCGMouseButtonLeft, x, y)
            return {"type": "action_result", "text": f"Left-clicked at ({x}, {y})"}
        else:
            x, y = get_cursor_position()
            click(kCGMouseButtonLeft, x, y)
            return {"type": "action_result", "text": f"Left-clicked at ({x}, {y})"}

    elif action_type == "right_click":
        coord = action.get("coordinate")
        if coord:
            x, y = coord
            click(kCGMouseButtonRight, x, y)
            return {"type": "action_result", "text": f"Right-clicked at ({x}, {y})"}
        else:
            x, y = get_cursor_position()
            click(kCGMouseButtonRight, x, y)
            return {"type": "action_result", "text": f"Right-clicked at ({x}, {y})"}

    elif action_type == "double_click":
        coord = action.get("coordinate")
        if coord:
            x, y = coord
        else:
            x, y = get_cursor_position()
        double_click(x, y)
        return {"type": "action_result", "text": f"Double-clicked at ({x}, {y})"}

    elif action_type == "middle_click":
        coord = action.get("coordinate")
        if coord:
            x, y = coord
        else:
            x, y = get_cursor_position()
        click(kCGMouseButtonCenter, x, y)
        return {"type": "action_result", "text": f"Middle-clicked at ({x}, {y})"}

    elif action_type == "left_click_drag":
        sx, sy = action["start_coordinate"]
        ex, ey = action["coordinate"]
        left_click_drag(sx, sy, ex, ey)
        return {"type": "action_result",
                "text": f"Dragged from ({sx}, {sy}) to ({ex}, {ey})"}

    elif action_type == "scroll":
        x, y = action["coordinate"]
        scroll_x = int(action.get("scroll_x", 0))
        scroll_y = int(action.get("scroll_y", 0))
        scroll(x, y, scroll_x, scroll_y)
        return {"type": "action_result",
                "text": f"Scrolled ({scroll_x}, {scroll_y}) at ({x}, {y})"}

    elif action_type == "key":
        # "keys" or "text" field for the key(s) to press
        keys = action.get("keys") or [action.get("text", "")]
        # Try to use keycodes for simple combos; fall back to osascript
        try:
            keycodes = [_keycode_for(k) for k in keys]
            if len(keycodes) == 1:
                press_key(keycodes[0])
            else:
                press_key_combo(keycodes)
        except KeyError:
            press_keys_via_applescript(keys)
        return {"type": "action_result", "text": f"Pressed keys: {keys}"}

    elif action_type == "type":
        text = action["text"]
        type_text(text)
        return {"type": "action_result", "text": f"Typed: {text}"}

    elif action_type == "wait":
        duration_ms = int(action.get("duration", 1000))
        time.sleep(duration_ms / 1000.0)
        return {"type": "action_result", "text": f"Waited {duration_ms}ms"}

    elif action_type == "cursor_position":
        x, y = get_cursor_position()
        return {"type": "action_result",
                "text": f"Cursor at ({x}, {y})",
                "coordinate": [x, y]}

    else:
        return {"type": "error", "text": f"Unknown action: {action_type}"}


# ---------------------------------------------------------------------------
# Main agent loop
# ---------------------------------------------------------------------------

SYSTEM_PROMPT = """You are a helpful assistant with computer control capabilities.
You can see the user's screen and control their mouse and keyboard.

When you take actions:
- Wait briefly after clicks/keystrokes for the UI to respond (use the wait action if needed).
- After actions that might change the screen, take a new screenshot to see the result.
- Be precise with coordinates — look at the screenshot carefully before clicking.
- If an action doesn't work as expected, try a different approach.

Always describe what you're doing and why."""


def run_computer_use(
    user_message: str,
    model: str = "claude-opus-4-7",
    max_turns: int = 25,
    verbose: bool = True,
):
    """
    Run the Computer Use agent loop.

    1. Take initial screenshot
    2. Send user message + screenshot to Claude
    3. Execute any tool calls Claude makes
    4. Send results back (with fresh screenshots after visual actions)
    5. Repeat until Claude is done or max_turns reached
    """
    if not API_KEY:
        print("Error: Set ANTHROPIC_API_KEY environment variable.")
        print("  export ANTHROPIC_API_KEY=sk-ant-...")
        sys.exit(1)

    display_w, display_h = get_screen_size()
    if verbose:
        print(f"Display: {display_w}x{display_h}")

    # Take initial screenshot
    initial_b64, _, _ = take_screenshot()
    if verbose:
        print("Initial screenshot captured.")

    computer_tool = build_computer_tool(display_w, display_h)
    tools = [computer_tool]

    # Build initial messages with the screenshot
    messages = [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": user_message},
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": "image/png",
                        "data": initial_b64,
                    },
                },
            ],
        }
    ]

    for turn in range(max_turns):
        if verbose:
            print(f"\n--- Turn {turn + 1} ---")

        response = messages_create(
            model=model,
            max_tokens=16000,
            system=SYSTEM_PROMPT,
            messages=messages,
            tools=tools,
        )

        # Check stop reason
        stop_reason = response.get("stop_reason", "")
        content_blocks = response.get("content", [])

        if verbose:
            print(f"stop_reason: {stop_reason}")

        # Print text blocks
        assistant_text = ""
        tool_use_ids = []

        for block in content_blocks:
            if block.get("type") == "text":
                text = block["text"]
                print(f"\nClaude: {text}")
                assistant_text += text
            elif block.get("type") == "tool_use":
                tool_name = block.get("name", "")
                tool_input = block.get("input", {})
                print(f"\n[Tool Call: {tool_name}] {json.dumps(tool_input, indent=2)}")
                tool_use_ids.append(block["id"])

        # Append assistant's response to messages
        messages.append({"role": "assistant", "content": content_blocks})

        # If no tool calls, we're done
        if not tool_use_ids:
            if stop_reason == "end_turn":
                print("\n=== Done ===")
                return assistant_text
            else:
                print(f"\nUnexpected stop: {stop_reason}")
                return assistant_text

        # Execute tool calls and collect results
        tool_results = []
        for block in content_blocks:
            if block.get("type") != "tool_use":
                continue

            tool_name = block.get("name", "")
            tool_input = block.get("input", {})
            tool_use_id = block["id"]

            result = execute_computer_action(
                tool_input, display_w, display_h
            )

            if verbose:
                print(f"  -> {result.get('text', result.get('type', ''))}")

            # Build tool_result content
            tool_result_content = []

            if result.get("type") == "screenshot_result":
                tool_result_content.append({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": "image/png",
                        "data": result["base64"],
                    },
                })
                # Update display dimensions from actual screenshot
                display_w = result["width"]
                display_h = result["height"]
            elif result.get("type") == "action_result":
                # After visual actions, include a new screenshot
                if tool_input.get("action") in (
                    "left_click", "right_click", "middle_click",
                    "double_click", "left_click_drag", "scroll",
                    "mouse_move", "key", "type",
                ):
                    time.sleep(0.5)  # let UI settle
                    new_b64, w, h = take_screenshot()
                    tool_result_content.append({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": "image/png",
                            "data": new_b64,
                        },
                    })
                    display_w, display_h = w, h
                tool_result_content.append({
                    "type": "text",
                    "text": result.get("text", "Action completed."),
                })
            else:
                tool_result_content.append({
                    "type": "text",
                    "text": result.get("text", "Error executing action."),
                })

            tool_results.append({
                "type": "tool_result",
                "tool_use_id": tool_use_id,
                "content": tool_result_content,
            })

        messages.append({"role": "user", "content": tool_results})

    print(f"\n=== Reached max turns ({max_turns}) ===")
    return assistant_text if 'assistant_text' in dir() else ""


# ---------------------------------------------------------------------------
# Interactive mode
# ---------------------------------------------------------------------------

def interactive_mode():
    """Run in interactive mode — chat loop with Computer Use."""
    print("=" * 60)
    print("Computer Use Demo — Interactive Mode")
    print("Type your instructions. Type 'quit' to exit.")
    print("Make sure Terminal has Accessibility permission!")
    print("=" * 60)

    display_w, display_h = get_screen_size()
    print(f"Display: {display_w}x{display_h}")

    computer_tool = build_computer_tool(display_w, display_h)
    tools = [computer_tool]

    messages = []

    while True:
        try:
            user_input = input("\n>> ").strip()
        except (EOFError, KeyboardInterrupt):
            print("\nGoodbye!")
            break

        if user_input.lower() in ("quit", "exit", "q"):
            print("Goodbye!")
            break

        if not user_input:
            continue

        # Take screenshot and add user message
        b64, w, h = take_screenshot()
        display_w, display_h = w, h

        messages.append({
            "role": "user",
            "content": [
                {"type": "text", "text": user_input},
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": "image/png",
                        "data": b64,
                    },
                },
            ],
        })

        # Agent loop for this turn
        for _ in range(15):
            response = messages_create(
                model="claude-opus-4-7",
                max_tokens=16000,
                system=SYSTEM_PROMPT,
                messages=messages,
                tools=tools,
            )

            content_blocks = response.get("content", [])
            stop_reason = response.get("stop_reason", "")

            has_tool_use = False

            for block in content_blocks:
                if block.get("type") == "text":
                    print(f"\nClaude: {block['text']}")
                elif block.get("type") == "tool_use":
                    has_tool_use = True
                    tool_input = block.get("input", {})
                    print(f"\n[Action: {tool_input.get('action', '?')}]")

            messages.append({"role": "assistant", "content": content_blocks})

            if not has_tool_use:
                break

            # Execute tools
            tool_results = []
            for block in content_blocks:
                if block.get("type") != "tool_use":
                    continue

                result = execute_computer_action(
                    block.get("input", {}), display_w, display_h
                )

                result_content = []
                if result.get("type") == "screenshot_result":
                    result_content.append({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": "image/png",
                            "data": result["base64"],
                        },
                    })
                    display_w, display_h = result["width"], result["height"]
                elif result.get("type") == "action_result":
                    time.sleep(0.5)
                    new_b64, w, h = take_screenshot()
                    result_content.append({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": "image/png",
                            "data": new_b64,
                        },
                    })
                    result_content.append({
                        "type": "text",
                        "text": result.get("text", "Done."),
                    })
                    display_w, display_h = w, h
                else:
                    result_content.append({
                        "type": "text",
                        "text": result.get("text", "Error."),
                    })

                tool_results.append({
                    "type": "tool_result",
                    "tool_use_id": block["id"],
                    "content": result_content,
                })

            messages.append({"role": "user", "content": tool_results})


# ---------------------------------------------------------------------------
# CLI entry point
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] in ("-i", "--interactive"):
        interactive_mode()
    elif len(sys.argv) > 1:
        run_computer_use(" ".join(sys.argv[1:]))
    else:
        print(__doc__)
        print("Usage:")
        print("  python3 computer_use_demo.py 'your instruction here'")
        print("  python3 computer_use_demo.py --interactive")
        print("\nBefore running, set your API key:")
        print("  export ANTHROPIC_API_KEY=sk-ant-...")
        print("\nAlso grant Accessibility permission to Terminal.app in:")
        print("  System Settings > Privacy & Security > Accessibility")
