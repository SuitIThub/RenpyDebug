# Ren'Py debug hooks: breakpoints, stepping, variables, exceptions

from __future__ import division, absolute_import, with_statement, print_function, unicode_literals

import os
import sys
import threading
import traceback

import renpy

STEP_NONE = 0
STEP_NEXT = 1
STEP_IN = 2
STEP_OUT = 3

_paused = False
_pause_lock = threading.Condition()
_step_mode = STEP_NONE
_step_depth = 0
_step_stop_depth = 0
_breakpoints = {}  # (source, line) -> True, 1-based lines
_pause_requested = False
_exception_info = None
_exception_frames = None
_exception_stop = False
_pause_frames = None
_reload_requested = False
_pending_debug_reload = False
_reload_hook_installed = False
_current_node = None
_trace_fn = None
_server = None
_reloading = False
_pending_main_ops = []
_captured_locals = None
_captured_screen_scope = None
_screen_scope_name = None
_var_registry = {}
_next_var_id = 10000

STORE_SCOPE_REF = 1
LOCALS_SCOPE_REF = 2
SCREEN_SCOPE_REF = 3

_game_ready = False
_in_rpy_statement = False
_in_sl_screen = False
_step_target_depth = 0
_step_stop_context_depth = 0

_STARTUP_LABELS = frozenset([
    "_start",
    "_splashscreen",
    "_load_reload_game",
    "_save_reload_game",
    "_gl_test",
    "_invoke_main_menu",
    "_call_splashscreen_1",
    "_call__load_reload_game_1",
])


def set_server(server):
    global _server
    _server = server


def normalize_source(source):
    if not source:
        return source
    source = source.replace("\\", "/")
    if source.startswith("game/"):
        return source[5:]
    return source


def normalize_path_for_vscode(source, line):
    """Return absolute path for VS Code."""
    if not source:
        return None, line
    source = source.replace("\\", "/")
    gamedir = renpy.config.gamedir.replace("\\", "/")
    basedir = renpy.config.basedir.replace("\\", "/")

    if os.path.isabs(source):
        return os.path.normpath(source), line

    if source.startswith("game/"):
        return os.path.normpath(os.path.join(basedir, source)), line

    return os.path.normpath(os.path.join(gamedir, source)), line


def canonical_source_keys(source):
    """Return normalized path keys used to match breakpoints."""
    if not source:
        return []

    raw = source.replace("\\", "/")
    keys = []
    if raw.startswith("game/"):
        keys.append(os.path.normcase(raw).replace("\\", "/"))

    path, _ = normalize_path_for_vscode(source, 1)
    if not path:
        return keys

    norm = os.path.normcase(path).replace("\\", "/")
    keys.append(norm)

    gamedir = os.path.normcase(renpy.config.gamedir).replace("\\", "/")
    basedir = os.path.normcase(renpy.config.basedir).replace("\\", "/")

    if norm.startswith(gamedir):
        rel = norm[len(gamedir):].lstrip("/")
        if rel:
            keys.append(rel)

    if norm.startswith(basedir):
        rel = norm[len(basedir):].lstrip("/")
        if rel:
            keys.append(rel)
            if rel.startswith("game/"):
                keys.append(rel[5:])

    if "/game/" in norm:
        keys.append(norm.split("/game/", 1)[1])

    seen = set()
    unique = []
    for key in keys:
        if key and key not in seen:
            seen.add(key)
            unique.append(key)
    return unique


def set_breakpoints(breakpoints):
    global _breakpoints
    _breakpoints = {}
    for bp in breakpoints:
        source = bp.get("source", "")
        line = int(bp.get("line", 0))
        if not source or line <= 0:
            continue
        for key in canonical_source_keys(source):
            _breakpoints[(key, line)] = True


def clear_breakpoints():
    global _breakpoints
    _breakpoints = {}


def request_pause():
    global _pause_requested
    _pause_requested = True


def detach_debugger():
    """Release any pause and stop tracing when the IDE disconnects."""
    clear_breakpoints()
    continue_execution()
    disable_python_tracing()
    # Keep statement hooks installed but inert: without breakpoints / step mode
    # they will not pause. Clearing breakpoints prevents a frozen game after disconnect.


def continue_execution():
    global _paused, _step_mode, _pause_requested, _step_depth, _step_stop_depth
    global _reload_requested, _exception_frames, _exception_info, _exception_stop
    global _captured_locals, _captured_screen_scope, _screen_scope_name
    global _step_target_depth, _step_stop_context_depth
    with _pause_lock:
        _paused = False
        _step_mode = STEP_NONE
        _pause_requested = False
        _reload_requested = False
        _exception_frames = None
        _exception_info = None
        _exception_stop = False
        _captured_locals = None
        _captured_screen_scope = None
        _screen_scope_name = None
        _step_target_depth = 0
        _step_stop_context_depth = 0
        _step_stop_depth = _step_depth
        _clear_var_registry()
        _pause_lock.notify_all()


def step_next():
    global _step_mode, _paused, _step_target_depth
    _step_mode = STEP_NEXT
    _step_target_depth = _get_call_depth()
    _paused = False
    with _pause_lock:
        _pause_lock.notify_all()


def step_in():
    global _step_mode, _paused
    _step_mode = STEP_IN
    _paused = False
    with _pause_lock:
        _pause_lock.notify_all()


def step_out():
    global _step_mode, _paused, _step_stop_context_depth
    _step_mode = STEP_OUT
    _step_stop_context_depth = max(0, _get_call_depth() - 1)
    _paused = False
    with _pause_lock:
        _pause_lock.notify_all()


def request_reload():
    """Request Ren'Py hot reload (save + reload scripts + load)."""
    global _reload_requested, _paused
    _reload_requested = True
    _paused = False
    with _pause_lock:
        _pause_lock.notify_all()


def schedule_debug_reload():
    """Schedule hot reload on the Ren'Py main thread."""
    global _pending_debug_reload
    _pending_debug_reload = True


def trigger_hot_reload():
    """Unblock the debugger and schedule reload on the main thread."""
    continue_execution()
    schedule_debug_reload()
    if _server:
        _server.send_continued()


def process_debug_reload():
    """Run pending reload requests on the main thread."""
    global _pending_debug_reload, _reload_requested
    if _reloading:
        return
    if _reload_requested:
        _reload_requested = False
        _perform_reload()
        return
    if _pending_debug_reload:
        _pending_debug_reload = False
        _perform_reload()


def _perform_reload():
    prepare_for_reload()
    import renpy.exports as exports
    exports.reload_script()


def prepare_for_reload():
    """Unblock the main thread and disable tracing before a script reload."""
    global _paused, _reload_requested, _pause_frames, _reloading, _pending_debug_reload
    global _exception_frames, _exception_info, _exception_stop, _game_ready
    if _reloading:
        return
    _reloading = True
    _game_ready = False
    _paused = False
    _reload_requested = False
    _pending_debug_reload = False
    _pause_frames = None
    _exception_frames = None
    _exception_info = None
    _exception_stop = False
    _reset_ui_state()
    _clear_var_registry()
    disable_python_tracing()
    with _pause_lock:
        _pause_lock.notify_all()


def _reset_ui_state():
    """Clear screens and UI stacks so reload can call ui.interact safely."""
    try:
        ctx = renpy.game.context()
        for layer in renpy.config.layers:
            ctx.scene_lists.clear(layer)
        renpy.ui.reset()
    except Exception:
        pass


def finish_reload():
    """Re-enable debugging after Ren'Py finished reloading scripts."""
    global _reloading
    _reloading = False
    rebootstrap_hooks()


def _is_debug_frame(filename):
    if not filename:
        return True
    filename = filename.replace("\\", "/").lower()
    return (
        "/_renpy_debug/" in filename
        or filename.endswith("/renpy_debug_hooks.py")
        or filename.endswith("/renpy_debug_server.py")
        or filename.endswith("/renpy_debug_protocol.py")
        or "/renpy/" in filename
        or filename.endswith("/threading.py")
        or "/lib/python" in filename
        or "/py3-" in filename
    )


def _is_game_source_file(filename):
    """True for game .rpy/.rpym files (absolute or elided Ren'Py paths)."""
    if not filename or _is_debug_frame(filename):
        return False

    fn = filename.replace("\\", "/")
    lower = fn.lower()

    if lower.endswith(".rpy") or lower.endswith(".rpym"):
        if lower.startswith("renpy/") or lower.startswith("common/"):
            return False
        return True

    gamedir = renpy.config.gamedir.replace("\\", "/").lower()
    basedir = renpy.config.basedir.replace("\\", "/").lower()
    if lower.startswith(gamedir) or gamedir in lower:
        return True
    if lower.startswith(basedir + "/game/") or "/game/" in lower:
        return True
    return False


def _frame_from_location(filename, line_number, name):
    if not _is_game_source_file(filename):
        return None
    path, ln = normalize_path_for_vscode(filename, line_number)
    if not path:
        return None
    return {
        "name": name or "renpy",
        "source": path,
        "line": ln,
        "column": 0,
    }


def _set_pause_frames(source, line, name="renpy"):
    global _pause_frames
    frame = _frame_from_location(source, line, name)
    _pause_frames = [frame] if frame else []


def _pause_at(source, line, reason="breakpoint", sl_context=None):
    path, ln = normalize_path_for_vscode(source, line)
    _set_pause_frames(source, line)
    _capture_debug_state(sl_context=sl_context)
    _notify_stopped(reason, "%s:%d" % (path, ln))
    wait_while_paused()


def _build_frames_from_traceback(exc_tb, traceback_fn=None):
    """Build stack frames from the actual exception, preferring game .rpy files."""
    frames = []

    if exc_tb is not None:
        try:
            import renpy.error as rerror
            full_tl = rerror.traceback_list(exc_tb)
            filtered = rerror.filter_traceback_list(full_tl)
            source_list = filtered if filtered else full_tl
            for filename, line_number, name, _line_text in source_list:
                frame = _frame_from_location(filename, line_number, name)
                if frame:
                    frames.append(frame)
        except Exception:
            pass

    if not frames and traceback_fn and os.path.exists(traceback_fn):
        try:
            with open(traceback_fn, "r", encoding="utf-8", errors="replace") as f:
                content = f.read()
            frames = _parse_traceback_text(content)
        except Exception:
            pass

    if not frames:
        try:
            ctx = renpy.game.context()
            node = getattr(ctx, "current_node", None)
            if node:
                frame = _frame_from_location(
                    getattr(node, "filename", ""),
                    getattr(node, "linenumber", 0),
                    getattr(node, "name", "renpy"),
                )
                if frame:
                    frames.append(frame)
        except Exception:
            pass

    frames.reverse()
    return frames


def _parse_traceback_text(content):
    """Parse Ren'Py traceback.txt / full traceback text for game frames."""
    import re
    frames = []
    pattern = re.compile(
        r'File "([^"]+)", line (\d+), in ([^\n]+)',
        re.MULTILINE,
    )
    for match in pattern.finditer(content):
        filename = match.group(1)
        line_number = int(match.group(2))
        name = match.group(3).strip()
        frame = _frame_from_location(filename, line_number, name)
        if frame:
            frames.append(frame)
    return frames


def _extract_main_thread_game_frames():
    """Collect game .rpy frames from the Ren'Py main thread."""
    frames = []
    try:
        main_id = threading.main_thread().ident
        current_frames = sys._current_frames()
        frame = current_frames.get(main_id)
        if frame is None:
            return frames

        while frame:
            code = frame.f_code
            filename = code.co_filename
            if _is_game_source_file(filename):
                entry = _frame_from_location(filename, frame.f_lineno, code.co_name)
                if entry:
                    frames.append(entry)
            frame = frame.f_back
        frames.reverse()
    except Exception:
        pass
    return frames


def is_paused():
    return _paused


def wait_while_paused():
    with _pause_lock:
        while _paused and not _reloading:
            _drain_pending_main_ops()
            _pause_lock.wait(0.05)


def _drain_pending_main_ops():
    while _pending_main_ops:
        op = _pending_main_ops.pop(0)
        try:
            op()
        except Exception:
            pass


def _run_on_main_thread(fn, timeout=5.0):
    if threading.current_thread() is threading.main_thread():
        return fn()

    result_box = {}
    error_box = {}
    done = threading.Event()

    def op():
        try:
            result_box["value"] = fn()
        except Exception as exc:
            error_box["error"] = exc
        finally:
            done.set()

    with _pause_lock:
        _pending_main_ops.append(op)
        _pause_lock.notify_all()

    if not done.wait(timeout):
        raise TimeoutError("Debug operation timed out on main thread")
    if "error" in error_box:
        raise error_box["error"]
    return result_box.get("value")


def _clear_var_registry():
    global _var_registry, _next_var_id
    _var_registry = {}
    _next_var_id = 10000


def _capture_debug_state(exc_tb=None, sl_context=None):
    global _captured_locals, _captured_screen_scope, _screen_scope_name
    _clear_var_registry()
    _captured_screen_scope = None
    _screen_scope_name = None
    if sl_context is not None:
        _captured_screen_scope = _extract_screen_scope(sl_context)
        try:
            _screen_scope_name = str(sl_context.scope.get("_name", "screen"))
        except Exception:
            _screen_scope_name = "screen"
    _captured_locals = _extract_locals(exc_tb)


def _extract_screen_scope(sl_context):
    scope_map = {}
    try:
        scope = getattr(sl_context, "scope", None) or {}
        for key, value in scope.items():
            key = str(key)
            if key.startswith("_"):
                continue
            scope_map[key] = value

        root_scope = getattr(sl_context, "root_scope", None)
        if root_scope is not None and root_scope is not scope:
            for key, value in root_scope.items():
                key = str(key)
                if key.startswith("_"):
                    continue
                if key not in scope_map:
                    scope_map[key] = value
    except Exception:
        pass
    return scope_map


def _extract_locals(exc_tb=None):
    locals_map = {}
    frames = []
    try:
        if exc_tb is not None:
            frame = exc_tb.tb_frame
            while frame is not None:
                frames.append(frame)
                frame = frame.f_back
        else:
            main_id = threading.main_thread().ident
            frame = sys._current_frames().get(main_id)
            while frame is not None:
                frames.append(frame)
                frame = frame.f_back

        for frame in frames:
            filename = frame.f_code.co_filename.replace("\\", "/")
            if _is_debug_frame(filename):
                continue
            if _is_game_source_file(filename) or "/game/" in filename.lower():
                for key, value in frame.f_locals.items():
                    if not str(key).startswith("_"):
                        locals_map[str(key)] = value
    except Exception:
        pass
    return locals_map


def _get_eval_namespace():
    namespace = {}
    try:
        namespace.update(renpy.store.__dict__)
    except Exception:
        pass
    if _captured_locals:
        namespace.update(_captured_locals)
    if _captured_screen_scope:
        namespace.update(_captured_screen_scope)
    return namespace


def _format_value(value):
    try:
        text = repr(value)
    except Exception as exc:
        text = "<error: %s>" % exc
    if len(text) > 500:
        text = text[:497] + "..."
    return text


def _value_type_name(value):
    try:
        return type(value).__name__
    except Exception:
        return "unknown"


def _can_expand(value):
    if isinstance(value, dict):
        return True
    if isinstance(value, (list, tuple, set)):
        return True
    try:
        return hasattr(value, "__dict__") and bool(getattr(value, "__dict__", None))
    except Exception:
        return False


def _register_value(value):
    global _next_var_id
    ref = _next_var_id
    _next_var_id += 1
    _var_registry[ref] = value
    return ref


def _format_variable(name, value):
    entry = {
        "name": str(name),
        "type": _value_type_name(value),
        "variablesReference": 0,
    }
    if _can_expand(value):
        entry["variablesReference"] = _register_value(value)
        if isinstance(value, dict):
            entry["value"] = "{%d keys}" % len(value)
            entry["namedVariables"] = len(value)
        elif isinstance(value, (list, tuple)):
            entry["value"] = "[%d items]" % len(value)
            entry["indexedVariables"] = len(value)
        elif isinstance(value, set):
            entry["value"] = "{%d items}" % len(value)
            entry["indexedVariables"] = len(value)
        else:
            entry["value"] = _format_value(value)
    else:
        entry["value"] = _format_value(value)
    return entry


def _iter_child_variables(value):
    if isinstance(value, dict):
        for key in sorted(value.keys(), key=lambda item: str(item)):
            try:
                yield str(key), value[key]
            except Exception as exc:
                yield str(key), "<error: %s>" % exc
    elif isinstance(value, (list, tuple)):
        for index, item in enumerate(value):
            yield "[%d]" % index, item
    elif isinstance(value, set):
        for index, item in enumerate(sorted(value, key=lambda item: repr(item))):
            yield "[%d]" % index, item
    else:
        attrs = getattr(value, "__dict__", None)
        if isinstance(attrs, dict):
            for key in sorted(attrs.keys(), key=lambda item: str(item)):
                if str(key).startswith("_"):
                    continue
                try:
                    yield str(key), attrs[key]
                except Exception as exc:
                    yield str(key), "<error: %s>" % exc


def get_scope_definitions():
    scopes = []
    if _captured_screen_scope:
        label = "Screen"
        if _screen_scope_name:
            label = "Screen (%s)" % _screen_scope_name
        scopes.append({
            "name": label,
            "variablesReference": SCREEN_SCOPE_REF,
            "expensive": False,
            "presentationHint": "locals",
        })
    scopes.append({
        "name": "Locals",
        "variablesReference": LOCALS_SCOPE_REF,
        "expensive": False,
        "presentationHint": "locals",
    })
    scopes.append({
        "name": "Store",
        "variablesReference": STORE_SCOPE_REF,
        "expensive": True,
        "presentationHint": "globals",
    })
    return scopes


def get_variables_for_reference(ref):
    def collect():
        variables = []
        if ref == STORE_SCOPE_REF:
            store = renpy.store.__dict__
            for key in sorted(store.keys(), key=lambda item: str(item)):
                if str(key).startswith("_"):
                    continue
                try:
                    variables.append(_format_variable(key, store[key]))
                except Exception as exc:
                    variables.append({
                        "name": str(key),
                        "value": "<error: %s>" % exc,
                        "type": "error",
                        "variablesReference": 0,
                    })
        elif ref == LOCALS_SCOPE_REF:
            locals_map = _captured_locals or {}
            for key in sorted(locals_map.keys(), key=lambda item: str(item)):
                variables.append(_format_variable(key, locals_map[key]))
        elif ref == SCREEN_SCOPE_REF:
            screen_map = _captured_screen_scope or {}
            for key in sorted(screen_map.keys(), key=lambda item: str(item)):
                variables.append(_format_variable(key, screen_map[key]))
        elif ref in _var_registry:
            for child_name, child_value in _iter_child_variables(_var_registry[ref]):
                variables.append(_format_variable(child_name, child_value))
        return variables

    if threading.current_thread() is threading.main_thread() or not _paused:
        return collect()
    return _run_on_main_thread(collect) or []


def get_store_variables():
    """Return game store variables for the variables panel."""
    items = get_variables_for_reference(STORE_SCOPE_REF)
    result = []
    for item in items:
        result.append((item.get("name", "?"), item.get("value", "")))
    return result


def _get_call_depth():
    try:
        return max(0, len(renpy.game.contexts) - 1)
    except Exception:
        return 0


def _is_startup_execution():
    try:
        current = str(renpy.game.context().current or "")
        if current in _STARTUP_LABELS:
            return True
        if current.startswith("_call__load_reload"):
            return True
        if current.startswith("_call_splashscreen"):
            return True
    except Exception:
        pass
    return False


def _update_game_ready_from_state():
    global _game_ready
    try:
        ctx = renpy.game.context()
        if getattr(ctx, "init_phase", False):
            _game_ready = False
            return
        if getattr(renpy.store, "main_menu", False):
            _game_ready = True
            return
        if _is_startup_execution():
            return
        _game_ready = True
    except Exception:
        pass


def _breakpoint_allowed():
    if _pause_requested or _step_mode != STEP_NONE:
        return True
    try:
        if renpy.game.context().init_phase:
            return True
    except Exception:
        pass
    return _game_ready


def _should_break_screen(source, line, context):
    if context is None:
        return None
    if getattr(context, "predicting", False):
        return None
    # Screens re-run on every frame during UPDATE; avoid re-hitting passive breakpoints.
    if getattr(context, "updating", False) and _step_mode == STEP_NONE and not _pause_requested:
        return None
    if not source or line <= 0:
        return None
    return _should_break_at(source, line, allow_step=True)


def _should_break_at(source, line, allow_step=True):
    global _paused, _step_mode, _pause_requested

    if _reloading:
        return None

    if _pause_requested:
        _pause_requested = False
        _paused = True
        return "pause"

    if _breakpoint_allowed():
        for key in canonical_source_keys(source):
            if (key, line) in _breakpoints:
                _paused = True
                return "breakpoint"

    if not allow_step:
        return None

    if _step_mode == STEP_IN:
        _paused = True
        _step_mode = STEP_NONE
        return "step"

    if _step_mode == STEP_NEXT:
        if _get_call_depth() <= _step_target_depth:
            _paused = True
            _step_mode = STEP_NONE
            return "step"

    if _step_mode == STEP_OUT:
        if _get_call_depth() <= _step_stop_context_depth:
            _paused = True
            _step_mode = STEP_NONE
            return "step"

    return None


def _notify_stopped(reason, description):
    if _server:
        _server.send_stopped(reason, description)


def statement_callback(name):
    """Called before each Ren'Py statement via config.statement_callbacks."""
    global _current_node

    try:
        ctx = renpy.game.context()
        node = getattr(ctx, "current_node", None)
        if node is None:
            node = _current_node
        if node is None:
            return

        source = getattr(node, "filename", "")
        line = int(getattr(node, "linenumber", 0))

        reason = _should_break_at(source, line)
        if reason:
            _pause_at(source, line, reason)
    except Exception:
        pass


def _trace_dispatch(frame, event, arg):
    global _step_depth

    if _reloading:
        return _trace_dispatch

    if event == "call":
        _step_depth += 1
    elif event == "return":
        _step_depth = max(0, _step_depth - 1)

    if event != "line":
        return _trace_dispatch

    if _in_rpy_statement:
        return _trace_dispatch

    if _in_sl_screen and _step_mode != STEP_NONE:
        return _trace_dispatch

    filename = frame.f_code.co_filename
    lineno = frame.f_lineno

    if not _is_game_source_file(filename):
        return _trace_dispatch

    reason = _should_break_at(filename, lineno, allow_step=False)
    if reason:
        _pause_at(filename, lineno, reason)

    return _trace_dispatch


def _python_trace_callback():
    if not _reloading:
        enable_python_tracing()


def enable_python_tracing():
    global _trace_fn
    if _reloading:
        return
    sys.settrace(_trace_dispatch)
    _trace_fn = _trace_dispatch


def disable_python_tracing():
    global _trace_fn
    sys.settrace(None)
    try:
        threading.settrace(None)
    except AttributeError:
        pass
    _trace_fn = None


def install_statement_hook(force=False):
    install_execution_hook(force=force)


def install_reload_hook():
    """Call prepare_for_reload before Ren'Py's native reload (Shift+R, etc.)."""
    global _reload_hook_installed
    if _reload_hook_installed:
        return
    _reload_hook_installed = True

    import renpy.exports as exports
    original_reload = exports.reload_script

    def wrapped_reload():
        prepare_for_reload()
        return original_reload()

    exports.reload_script = wrapped_reload


def install_reload_callback():
    """Process pending reload requests during the interact loop."""
    def periodic_reload():
        if _paused or _reloading:
            return
        process_debug_reload()

    if periodic_reload not in renpy.config.periodic_callbacks:
        renpy.config.periodic_callbacks.append(periodic_reload)


def install_game_ready_hook():
    def on_start_interact():
        _update_game_ready_from_state()

    if on_start_interact not in renpy.config.start_interact_callbacks:
        renpy.config.start_interact_callbacks.append(on_start_interact)


def install_screen_hook(force=False):
    """Wrap screen language (SLNode) execute methods for breakpoints."""
    import renpy.sl2.slast as slast

    if getattr(slast, "_renpy_debug_sl_wrapped", False) and not force:
        return
    slast._renpy_debug_sl_wrapped = True

    def wrap_sl_execute(cls):
        if not hasattr(cls, "execute"):
            return
        orig = cls.execute
        if getattr(orig, "_renpy_debug_sl_wrapped", False) and not force:
            return

        def wrapped(self, context):
            global _in_sl_screen
            if _reloading:
                return orig(self, context)
            enable_python_tracing()
            loc = getattr(self, "location", None)
            if loc and len(loc) >= 2:
                source, line = loc[0], int(loc[1])
                reason = _should_break_screen(source, line, context)
                if reason:
                    _pause_at(source, line, reason, sl_context=context)
                    if _reloading:
                        return
            _in_sl_screen = True
            try:
                return orig(self, context)
            finally:
                _in_sl_screen = False

        wrapped._renpy_debug_sl_wrapped = True
        cls.execute = wrapped

    for name in dir(slast):
        try:
            obj = getattr(slast, name)
            if isinstance(obj, type) and issubclass(obj, slast.SLNode):
                wrap_sl_execute(obj)
        except Exception:
            pass


def install_early_hooks():
    """Install debug hooks as early as possible during init."""
    install_reload_hook()
    install_reload_callback()
    install_game_ready_hook()
    install_statement_hook(force=True)
    install_screen_hook(force=True)
    install_exception_handler()
    install_python_trace_callback()
    enable_python_tracing()


def rebootstrap_hooks():
    """Re-install hooks after Ren'Py hot reload."""
    install_early_hooks()


def install_python_trace_callback():
    if _python_trace_callback not in renpy.config.python_callbacks:
        renpy.config.python_callbacks.append(_python_trace_callback)


def install_execution_hook(force=False):
    """Wrap all Ren'Py AST Node.execute methods to check breakpoints."""
    import renpy.ast as past

    if getattr(past, "_renpy_debug_wrapped", False) and not force:
        return
    past._renpy_debug_wrapped = True

    def wrap_execute(cls):
        if not hasattr(cls, "execute"):
            return
        orig = cls.execute
        if getattr(orig, "_renpy_debug_wrapped", False) and not force:
            return

        def wrapped(self):
            global _in_rpy_statement
            if _reloading:
                return orig(self)
            process_debug_reload()
            enable_python_tracing()
            _update_game_ready_from_state()
            source = getattr(self, "filename", "")
            line = int(getattr(self, "linenumber", 0))
            reason = _should_break_at(source, line, allow_step=True)
            if reason:
                _pause_at(source, line, reason)
                if _reloading:
                    return
            _in_rpy_statement = True
            try:
                return orig(self)
            finally:
                _in_rpy_statement = False

        wrapped._renpy_debug_wrapped = True
        cls.execute = wrapped

    for name in dir(past):
        try:
            obj = getattr(past, name)
            if isinstance(obj, type) and issubclass(obj, past.Node):
                wrap_execute(obj)
        except Exception:
            pass


def exception_handler(short, full, traceback_fn):
    global _paused, _exception_info, _exception_frames, _exception_stop
    exc_type, exc_value, exc_tb = sys.exc_info()
    exc_message = "%s: %s" % (
        exc_type.__name__ if exc_type else "Exception",
        exc_value,
    )
    frames = _build_frames_from_traceback(exc_tb, traceback_fn)
    _exception_stop = True
    _exception_frames = frames[:1] if frames else []
    _exception_info = {
        "message": exc_message,
        "type_name": exc_type.__name__ if exc_type else "Exception",
    }
    _capture_debug_state(exc_tb)
    _paused = True
    top = _exception_frames[0] if _exception_frames else None
    location = "%s:%d" % (top["source"], top["line"]) if top else exc_message
    if _server:
        _server.send_stopped("exception", location)
        _server.send_output(exc_message + "\n", "stderr")
    wait_while_paused()

    if _pending_debug_reload:
        process_debug_reload()
        return True

    # Do not swallow the exception — delegate to Ren'Py's normal recovery UI.
    import renpy.display.error as display_error
    _exception_stop = False
    _exception_frames = None
    _exception_info = None
    return display_error.report_exception(short, full, traceback_fn)


def is_exception_stop():
    return _exception_stop


def install_exception_handler():
    renpy.config.exception_handler = exception_handler


def get_stack_frames():
    """Build stack frames for the debugger UI."""
    if _exception_stop:
        return list(_exception_frames) if _exception_frames else []
    if _pause_frames:
        return list(_pause_frames)

    frames = _extract_main_thread_game_frames()
    if frames:
        frames.reverse()
        return frames

    try:
        ctx = renpy.game.context()
        node = getattr(ctx, "current_node", None)
        if node:
            frame = _frame_from_location(
                getattr(node, "filename", ""),
                getattr(node, "linenumber", 0),
                getattr(node, "name", "renpy"),
            )
            if frame:
                return [frame]
    except Exception:
        pass
    return []


def get_exception_info():
    return _exception_info


def evaluate_expression(expr, frame_id=None, context=None):
    expr = (expr or "").strip()
    if expr.startswith("$"):
        expr = expr[1:].strip()
    if not expr:
        return {"result": "Error: empty expression", "variablesReference": 0, "type": "error"}

    def evaluate():
        namespace = _get_eval_namespace()
        try:
            return eval(expr, namespace, namespace)
        except SyntaxError:
            if expr in namespace:
                return namespace[expr]
            raise NameError("name '%s' is not defined" % expr)

    try:
        if threading.current_thread() is threading.main_thread() or not _paused:
            value = evaluate()
        else:
            value = _run_on_main_thread(evaluate)
    except Exception as exc:
        return {"result": "Error: %s" % exc, "variablesReference": 0, "type": "error"}

    entry = _format_variable("<eval>", value)
    return {
        "result": entry.get("value", ""),
        "variablesReference": entry.get("variablesReference", 0),
        "type": entry.get("type", "unknown"),
    }
