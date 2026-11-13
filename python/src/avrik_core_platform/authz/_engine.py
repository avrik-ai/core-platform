"""Cedar evaluation with cedarpy, on policy slices parsed once each (research R6).

Each slice is parsed with ``PolicySet.from_str`` and kept in an LRU of 256 on the bundle version's snapshot, keyed by
the slice's policy ids. cedarpy numbers policies in order (``policy0``, ``policy1``…), so reasons and errors map
back to the bundle's policy ids by position. Any error, from the engine or from a policy, denies (FR-014).
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any

import cedarpy

from ._bundle import Snapshot
from ._loader import Loaded

CACHE_SIZE = 256

_POLICY_REFERENCE = re.compile(r"policy(\d+)")
_EVALUATION_ERROR = re.compile(r"^error while evaluating policy `policy(\d+)`: (.*)$", re.DOTALL)


@dataclass(frozen=True)
class Outcome:
    """One decision: "allow", "deny" or "not-found", with the sorted determining policy ids."""

    decision: str
    policies: tuple[str, ...] = ()
    errors: tuple[str, ...] = ()
    reason: str = ""  # the gate's or input check's reason for a not-found decision

    def error_text(self) -> str:
        """What a decision record's error holds: the evaluation errors, or the gate's reason."""
        return "; ".join(self.errors) if self.errors else self.reason


def policy_set(s: Snapshot, ids: tuple[str, ...]) -> cedarpy.PolicySet:
    """The slice's parsed policies, from the snapshot's LRU: a new bundle version is a new snapshot and cache."""
    with s.slice_lock:
        found = s.slice_cache.get(ids)
        if found is not None:
            s.slice_cache.move_to_end(ids)
            return found
    parsed = cedarpy.PolicySet.from_str("\n".join(s.policies[policy_id] for policy_id in ids))
    with s.slice_lock:
        s.slice_cache[ids] = parsed
        while len(s.slice_cache) > CACHE_SIZE:
            s.slice_cache.popitem(last=False)
    return parsed


def _mapped(ids: tuple[str, ...], reference: str) -> str:
    match = _POLICY_REFERENCE.fullmatch(reference)
    if match is None or int(match.group(1)) >= len(ids):
        raise ValueError(f"the engine named an unknown policy {reference!r}")
    return ids[int(match.group(1))]


def _error(ids: tuple[str, ...], text: str) -> str:
    match = _EVALUATION_ERROR.match(text)
    if match is None or int(match.group(1)) >= len(ids):
        return text
    return f"{ids[int(match.group(1))]}: {match.group(2)}"


def evaluate(s: Snapshot, base: Loaded, resources: list[tuple[dict[str, str], dict[str, Any] | None]]) -> list[Outcome]:
    """Decides one App's resources with the policy slice they share. ``resources`` are (uid, entity or None)."""
    if not resources:
        return []
    try:
        policies = policy_set(s, base.policy_ids)
        outcomes: list[Outcome | None] = [None] * len(resources)
        for batch in _batches(resources):
            entities = list(base.entities)
            added: set[tuple[str, str]] = set()
            for _, (uid, entity) in batch:
                if entity is not None and (uid["type"], uid["id"]) not in added:
                    added.add((uid["type"], uid["id"]))
                    entities.append(entity)
            requests = [
                {"principal": base.principal, "action": base.action, "resource": uid, "context": base.context}
                for _, (uid, _) in batch
            ]
            results = cedarpy.is_authorized_batch(requests, policies, json.dumps(entities))
            if len(results) != len(batch):
                raise RuntimeError("the engine answered a different number of requests")
            for (index, _), result in zip(batch, results, strict=True):
                determining = tuple(sorted(_mapped(base.policy_ids, ref) for ref in result.diagnostics.reasons))
                errors = tuple(_error(base.policy_ids, text) for text in result.diagnostics.errors)
                allowed = result.decision == cedarpy.Decision.Allow and not errors
                outcomes[index] = Outcome("allow" if allowed else "deny", determining, errors)
        if any(outcome is None for outcome in outcomes):
            raise RuntimeError("the engine left a request undecided")
        return [outcome for outcome in outcomes if outcome is not None]
    except Exception as error:  # fail closed: whatever went wrong, nothing is allowed
        message = f"the policy engine failed: {type(error).__name__}: {error}"
        return [Outcome("deny", (), (message,)) for _ in resources]


_Item = tuple[int, tuple[dict[str, str], dict[str, Any] | None]]


def _batches(resources: list[tuple[dict[str, str], dict[str, Any] | None]]) -> list[list[_Item]]:
    """Splits resources so no batch holds two different entities with one uid; the same resource twice is fine.

    Each item keeps its position, so answers go back in the caller's order.
    """
    batches: list[list[_Item]] = []
    seen: list[dict[tuple[str, str], dict[str, Any] | None]] = []
    for index, resource in enumerate(resources):
        uid, entity = resource
        key = (uid["type"], uid["id"])
        for number, known in enumerate(seen):
            if key not in known or known[key] == entity:
                known[key] = entity
                batches[number].append((index, resource))
                break
        else:
            seen.append({key: entity})
            batches.append([(index, resource)])
    return batches
