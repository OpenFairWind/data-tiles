"""Logging configuration shared by the DataTiles command-line entry points.

Installed console scripts call ``main()`` directly, so configuration placed
under ``if __name__ == "__main__"`` is never executed for them. Without this
helper, records below ``WARNING`` reach Python's last-resort handler and are
discarded, which silently suppresses command results such as profiles,
manifests, and license envelopes. Each entry point therefore configures the
``datatiles`` package logger explicitly: informational records (command
results and status) are written to standard output, while warnings and errors
are written to standard error. Handlers are rebuilt on every call so that
in-process invocations bind to the current process streams.
"""
from __future__ import annotations

import logging
import sys

PACKAGE_LOGGER = "datatiles"
_MARKER = "_datatiles_cli_handler"


class _BelowWarning(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return record.levelno < logging.WARNING


def configure_cli_logging(level: int = logging.INFO) -> logging.Logger:
    """Route ``datatiles.*`` records to stdout/stderr for a command invocation."""
    logger = logging.getLogger(PACKAGE_LOGGER)
    for handler in list(logger.handlers):
        if getattr(handler, _MARKER, False):
            logger.removeHandler(handler)
    formatter = logging.Formatter("%(message)s")
    output = logging.StreamHandler(sys.stdout)
    output.addFilter(_BelowWarning())
    diagnostics = logging.StreamHandler(sys.stderr)
    diagnostics.setLevel(logging.WARNING)
    for handler in (output, diagnostics):
        handler.setFormatter(formatter)
        setattr(handler, _MARKER, True)
        logger.addHandler(handler)
    logger.setLevel(level)
    logger.propagate = False
    return logger
