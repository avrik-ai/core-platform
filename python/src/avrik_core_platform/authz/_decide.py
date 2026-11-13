"""Deciding requests against a snapshot: the gates first, then Cedar, one policy slice per App (go/authz/loader.go)."""

from __future__ import annotations

from dataclasses import dataclass

from ._bundle import Snapshot
from ._engine import Outcome, evaluate
from ._loader import Holding, LoadInput, load_base, location_problem, module_problem, resource_entity


@dataclass(frozen=True)
class Decided:
    outcome: Outcome
    holdings: tuple[Holding, ...]


def decide(s: Snapshot, inputs: list[LoadInput]) -> list[Decided]:
    """Decides each input, in order. Inputs for the same principal, action and App share one evaluation."""
    answers: list[Decided | None] = [None] * len(inputs)
    groups: dict[tuple[str, str, str, str, str], list[int]] = {}
    for index, item in enumerate(inputs):
        problem = location_problem(s, item) or module_problem(s, item)
        if problem:
            # The reason goes into the decision record's error, as the console records it (feature 009).
            answers[index] = Decided(Outcome("not-found", reason=problem), ())
            continue
        key = (item.principal.type, item.principal.id, item.action, item.resource.app_id, item.credential_app)
        groups.setdefault(key, []).append(index)
    for indexes in groups.values():
        base = load_base(s, inputs[indexes[0]])
        resources = [resource_entity(s, inputs[index].resource, base.org) for index in indexes]
        held = tuple(base.holdings)
        for index, outcome in zip(indexes, evaluate(s, base, resources), strict=True):
            answers[index] = Decided(outcome, held)
    return [answer for answer in answers if answer is not None]
