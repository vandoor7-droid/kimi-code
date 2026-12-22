"""An opt-in deadline shared by the synchronous stages of one operation."""

import time
from contextlib import contextmanager
from contextvars import ContextVar

_deadline = ContextVar("mobile_operation_deadline", default=None)


@contextmanager
def operation_budget(seconds):
    deadline = time.monotonic() + seconds
    outer = _deadline.get()
    token = _deadline.set(min(outer, deadline) if outer is not None else deadline)
    try:
        yield
    finally:
        _deadline.reset(token)


def remaining_timeout(limit):
    deadline = _deadline.get()
    if deadline is None:
        return limit
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError(
            "operation deadline exhausted; preserve completed stages and inspect the last VERIFY_STAGE"
        )
    return min(limit, remaining)
