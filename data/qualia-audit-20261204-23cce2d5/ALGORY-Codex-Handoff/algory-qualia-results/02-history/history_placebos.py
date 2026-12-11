"""Predeclared random schedules matched to development-period breakout runs."""
from collections import Counter
import random

SEEDS = (20261001, 20261002, 20261003, 20261004, 20261005,
         20261006, 20261007, 20261008, 20261009, 20261010)


def long_runs(positions):
    runs, start = [], None
    for i, position in enumerate(positions):
        if position not in (0, 1):
            raise ValueError('position_must_be_binary')
        if position and start is None:
            start = i
        elif not position and start is not None:
            runs.append((start, i))
            start = None
    if start is not None:
        runs.append((start, len(positions)))
    return runs


def weak_composition(total, slots, rng):
    if slots == 0:
        if total:
            raise ValueError('no_flat_gap_slots')
        return []
    if slots == 1:
        return [total]
    separators = sorted(rng.sample(range(total + slots - 1), slots - 1))
    bounds = [-1] + separators + [total + slots - 1]
    return [bounds[i + 1] - bounds[i] - 1 for i in range(slots)]


def make_placebo(positions, seed):
    runs = long_runs(positions)
    if not runs:
        return [0] * len(positions)
    if len(runs) == 1 and runs[0] == (0, len(positions)):
        return [1] * len(positions)
    initial, terminal = runs[0][0] == 0, runs[-1][1] == len(positions)
    lengths = [end - start for start, end in runs]
    rng = random.Random(seed)
    left, right = int(initial), len(lengths) - int(terminal)
    middle = lengths[left:right]
    rng.shuffle(middle)
    permuted = lengths[:left] + middle + lengths[right:]
    min_gaps = [0 if initial else 1] + [1] * (len(runs) - 1) + [0 if terminal else 1]
    free = [i for i in range(len(min_gaps)) if not (i == 0 and initial) and not (i == len(runs) and terminal)]
    slack = len(positions) - sum(lengths) - sum(min_gaps)
    extras = weak_composition(slack, len(free), rng)
    gaps = min_gaps[:]
    for index, extra in zip(free, extras):
        gaps[index] += extra
    output = []
    for gap, duration in zip(gaps, permuted):
        output.extend([0] * gap)
        output.extend([1] * duration)
    output.extend([0] * gaps[-1])
    assert len(output) == len(positions)
    assert sum(output) == sum(positions)
    assert Counter(end - start for start, end in long_runs(output)) == Counter(lengths)
    assert output[0] == positions[0] and output[-1] == positions[-1]
    return output
