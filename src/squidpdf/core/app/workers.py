from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Protocol


class Workers(Protocol):
    @property
    def worker_count(self) -> int: ...

    async def run[T](self, timeout: float, task: Callable[[], T]) -> T:
        """`task` crosses processes: a function importable by name (a partial), not a lambda."""
        ...

    async def run_at_once[T](self, timeout: float, tasks: Sequence[Callable[[], T]]) -> list[T]:
        """One turn of the caller's for them all; their results in the order of `tasks`."""
        ...
