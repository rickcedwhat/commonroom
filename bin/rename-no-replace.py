#!/usr/bin/env python3
"""Atomically rename a directory only when its destination is absent."""

import ctypes
import errno
import os
import sys


def rename_no_replace(source, destination):
    if sys.platform == "darwin":
        libc = ctypes.CDLL(None, use_errno=True)
        operation = libc.renamex_np
        operation.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        result = operation(os.fsencode(source), os.fsencode(destination), 0x00000004)  # RENAME_EXCL
    elif sys.platform.startswith("linux"):
        libc = ctypes.CDLL(None, use_errno=True)
        operation = libc.renameat2
        operation.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        result = operation(-100, os.fsencode(source), -100, os.fsencode(destination), 1)  # AT_FDCWD, RENAME_NOREPLACE
    elif sys.platform == "win32":
        os.rename(source, destination)  # Windows rename refuses an existing destination.
        return
    else:
        raise OSError(errno.ENOTSUP, "Atomic no-replace rename is unavailable")
    if result != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), destination)


if __name__ == "__main__":
    try:
        rename_no_replace(sys.argv[1], sys.argv[2])
    except OSError as error:
        print(error, file=sys.stderr)
        sys.exit(17 if error.errno == errno.EEXIST else 1)
