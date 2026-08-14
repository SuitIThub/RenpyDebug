# Ren'Py DAP debug server (TCP)

from __future__ import division, absolute_import, with_statement, print_function, unicode_literals

import os
import socket
import threading
import traceback

from renpy_debug_protocol import read_message, write_message, make_response, make_event
import renpy_debug_hooks as hooks


class DebugServer(object):
    def __init__(self, port=14711):
        self.port = int(os.environ.get("RENPY_DEBUG_PORT", port))
        self.seq = 0
        self.client = None
        self.client_lock = threading.Lock()
        self.thread = None
        self.running = False
        self._frame_id = 1000

    def start(self):
        self.running = True
        hooks.set_server(self)
        if self.thread is not None and self.thread.is_alive():
            return
        self.thread = threading.Thread(target=self._serve, name="RenpyDebugServer")
        self.thread.daemon = True
        self.thread.start()

    def rebootstrap(self):
        """Called during Ren'Py hot reload before scripts finish loading."""
        hooks.set_server(self)

    def disconnect_client(self):
        with self.client_lock:
            if self.client is not None:
                try:
                    self.client.close()
                except Exception:
                    pass
                self.client = None

    def _serve(self):
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        server.bind(("127.0.0.1", self.port))
        server.listen(1)

        while self.running:
            try:
                client, _addr = server.accept()
                with self.client_lock:
                    self.client = client
                self._handle_client(client)
            except Exception:
                traceback.print_exc()

        server.close()

    def _handle_client(self, client):
        read_buf = [b""]

        def read_fn(n):
            while len(read_buf[0]) < n:
                chunk = client.recv(max(n - len(read_buf[0]), 4096))
                if not chunk:
                    return b""
                read_buf[0] += chunk
            result = read_buf[0][:n]
            read_buf[0] = read_buf[0][n:]
            return result

        def write_fn(data):
            client.sendall(data)

        while self.running:
            msg = read_message(read_fn)
            if msg is None:
                break
            if msg.get("type") == "request":
                self._handle_request(msg, write_fn)

        with self.client_lock:
            self.client = None
        try:
            client.close()
        except Exception:
            pass

    def _handle_request(self, msg, write_fn):
        seq = msg.get("seq", 0)
        command = msg.get("command", "")
        args = msg.get("arguments") or {}

        try:
            if command == "initialize":
                write_fn(self._encode(make_response(seq, True, command, {
                    "supportsConfigurationDoneRequest": True,
                    "supportsEvaluateForHovers": True,
                    "supportsExceptionInfoRequest": True,
                    "supportsExceptionDetails": False,
                })))
            elif command == "launch":
                write_fn(self._encode(make_response(seq, True, command)))
            elif command == "configurationDone":
                write_fn(self._encode(make_response(seq, True, command)))
            elif command == "disconnect":
                terminate = bool(args.get("terminateDebuggee", False))
                write_fn(self._encode(make_response(seq, True, command)))
                if terminate:
                    self.running = False
                else:
                    hooks.detach_debugger()
                    self.disconnect_client()
            elif command == "setBreakpoints":
                body = self._set_breakpoints(args)
                write_fn(self._encode(make_response(seq, True, command, body)))
            elif command == "threads":
                write_fn(self._encode(make_response(seq, True, command, {
                    "threads": [{"id": 1, "name": "Ren'Py Main"}]
                })))
            elif command == "stackTrace":
                body = self._stack_trace(args)
                write_fn(self._encode(make_response(seq, True, command, body)))
            elif command == "scopes":
                body = self._scopes(args)
                write_fn(self._encode(make_response(seq, True, command, body)))
            elif command == "variables":
                body = self._variables(args)
                write_fn(self._encode(make_response(seq, True, command, body)))
            elif command == "continue":
                hooks.continue_execution()
                write_fn(self._encode(make_response(seq, True, command, {"allThreadsContinued": True})))
            elif command == "next":
                hooks.step_next()
                write_fn(self._encode(make_response(seq, True, command)))
            elif command == "stepIn":
                hooks.step_in()
                write_fn(self._encode(make_response(seq, True, command)))
            elif command == "stepOut":
                hooks.step_out()
                write_fn(self._encode(make_response(seq, True, command)))
            elif command == "pause":
                hooks.request_pause()
                write_fn(self._encode(make_response(seq, True, command)))
            elif command == "evaluate":
                body = self._evaluate(args)
                write_fn(self._encode(make_response(seq, True, command, body)))
            elif command == "exceptionInfo":
                body = self._exception_info(args)
                write_fn(self._encode(make_response(seq, True, command, body)))
            elif command == "reloadScript":
                write_fn(self._encode(make_response(seq, True, command)))
                hooks.trigger_hot_reload()
            else:
                write_fn(self._encode(make_response(seq, True, command, {})))
        except Exception as e:
            write_fn(self._encode(make_response(seq, False, command, message=str(e))))

    def _set_breakpoints(self, args):
        source = args.get("source", {})
        path = source.get("path", "") if isinstance(source, dict) else ""
        path = path.replace("\\", "/")
        breakpoints = args.get("breakpoints", [])
        bps = []
        for bp in breakpoints:
            line = bp.get("line", 0)
            abs_path, _ = hooks.normalize_path_for_vscode(path, line)
            bps.append({"source": abs_path or path, "line": line})
        hooks.set_breakpoints(bps)
        verified = []
        for bp in breakpoints:
            verified.append({"verified": True, "line": bp.get("line", 0)})
        return {"breakpoints": verified}

    def _stack_trace(self, args):
        frames = hooks.get_stack_frames()
        if hooks.is_exception_stop():
            frames = frames[:1]
        stack_frames = []
        for i, f in enumerate(frames):
            self._frame_id += 1
            stack_frames.append({
                "id": self._frame_id,
                "name": f.get("name", "?"),
                "source": {"path": f.get("source", "")},
                "line": f.get("line", 1),
                "column": 1,
            })
        total = len(stack_frames)
        return {"stackFrames": stack_frames, "totalFrames": total}

    def _scopes(self, args):
        return {"scopes": hooks.get_scope_definitions()}

    def _variables(self, args):
        ref = int(args.get("variablesReference", 0) or 0)
        variables = hooks.get_variables_for_reference(ref)
        return {"variables": variables}

    def _evaluate(self, args):
        expr = args.get("expression", "")
        frame_id = args.get("frameId")
        context = args.get("context", "")
        return hooks.evaluate_expression(expr, frame_id=frame_id, context=context)

    def _exception_info(self, args):
        info = hooks.get_exception_info() or {}
        frames = hooks.get_stack_frames()
        top = frames[0] if frames else None
        location = ""
        if top:
            location = "%s:%d" % (top.get("source", ""), top.get("line", 0))
        message = info.get("message", "")
        body = {
            "exceptionId": 1,
            "breakMode": "always",
            "description": message,
        }
        if info:
            body["details"] = {
                "typeName": info.get("type_name", "Exception"),
                "message": message,
                "stackTrace": location,
            }
        return body

    def send_continued(self, thread_id=1, all_threads_continued=True):
        with self.client_lock:
            if not self.client:
                return
            self.seq += 1
            event = make_event("continued", {
                "threadId": thread_id,
                "allThreadsContinued": all_threads_continued,
            })
            event["seq"] = self.seq
            try:
                write_message(lambda d: self.client.sendall(d), event)
            except Exception:
                pass

    def send_stopped(self, reason, description):
        with self.client_lock:
            if not self.client:
                return
            self.seq += 1
            event = make_event("stopped", {
                "reason": reason,
                "threadId": 1,
                "text": description,
                "allThreadsStopped": True,
            })
            event["seq"] = self.seq
            try:
                write_message(lambda d: self.client.sendall(d), event)
            except Exception:
                pass

    def send_output(self, text, category="stdout"):
        with self.client_lock:
            if not self.client:
                return
            self.seq += 1
            event = make_event("output", {"category": category, "output": text})
            event["seq"] = self.seq
            try:
                write_message(lambda d: self.client.sendall(d), event)
            except Exception:
                pass

    def _encode(self, message):
        import json
        body = json.dumps(message, ensure_ascii=False).encode("utf-8")
        return ("Content-Length: %d\r\n\r\n" % len(body)).encode("utf-8") + body


_server_instance = None


def get_server():
    global _server_instance
    if _server_instance is None:
        _server_instance = DebugServer()
    return _server_instance
