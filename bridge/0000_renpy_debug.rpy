# Ren'Py Debug Bridge bootstrap
# Auto-injected into game/_renpy_debug/ during debug sessions

init -100 python:
    import os
    import sys
    if os.environ.get("RENPY_DEBUG") == "1":
        debug_dir = os.path.join(renpy.config.gamedir, "_renpy_debug")
        if debug_dir not in sys.path:
            sys.path.insert(0, debug_dir)
        import renpy_debug_hooks as hooks
        import renpy_debug_server
        server = renpy_debug_server.get_server()
        if server.running and server.thread is not None and server.thread.is_alive():
            server.rebootstrap()
        else:
            server.start()
        hooks.install_early_hooks()

init 999 python:
    import os
    import sys
    if os.environ.get("RENPY_DEBUG") == "1":
        debug_dir = os.path.join(renpy.config.gamedir, "_renpy_debug")
        if debug_dir not in sys.path:
            sys.path.insert(0, debug_dir)
        import renpy_debug_hooks as hooks
        hooks.finish_reload()
