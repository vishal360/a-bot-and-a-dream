"""Fixture-scoped offline independent oracle. No upstream imports."""
import json
import sys
from decimal import Decimal
from pathlib import Path

HOUR = 3_600_000
MICRO = 1_000_000
FIELDS = {
    'funding': ('t', 'positionAtoms', 'paymentMicros', 'cashMicros'),
    'skip': ('t', 'seq', 'reason'),
    'attempt': ('t', 'seq', 'requestedAtoms', 'filledAtoms', 'quoteMicros', 'feeMicros',
                'outcome', 'positionAtoms', 'cashMicros'),
}


def integer(text, scale):
    result = Decimal(str(text)) * scale
    assert result == result.to_integral_value()
    return int(result)


def ceildiv(numerator, denominator):
    return -(-numerator // denominator)


def projection(events):
    return [[e['kind'], *[e[key] for key in FIELDS[e['kind']]]] for e in events if e['kind'] in FIELDS]


def oracle(data, cap_available=False):
    c, m = data['config'], data['market']
    start, end = data['window']['fromMs'], data['window']['toMs']
    qscale, pscale = 10 ** m['sizeDecimals'], 10 ** m['priceDecimals']
    target, minimum = [integer(x, qscale) for x in (c['orderQuantity'], m['minBaseAmount'])]
    cash, position, ppm = integer(c['capital'], MICRO), 0, integer(c['feeBps'], 100)
    events, consumed, remaining, last = [], {}, 0, None
    schedule = [(r['timestamp'] * 1000, 0, 0, r) for r in data['funding']['rows']]
    schedule += [(t, 1, 0, None) for t in range(start, end, HOUR)]
    schedule += [(b['receivedMs'], 2, b['seq'], b) for b in data['observations']]
    for time, phase, seq, item in sorted(schedule, key=lambda item: item[:3]):
        if phase == 0:
            signed = -1 if item['direction'] == 'long' else 1
            value = integer(item['value'], 100_000_000)
            payment = signed * position * value * MICRO // (qscale * 100_000_000)
            cash += payment
            events.append(['funding', time, str(position), str(payment), str(cash)])
            continue
        if phase == 1:
            decision, remaining, attempts = time, target - position, 0
            continue
        age = time - item['publicationMs']
        if age >= 0:
            last = item
        if (remaining < minimum or attempts == c['maxAttemptsPerIntent']
                or not decision + c['latencyMs'] <= time < decision + c['attemptWindowMs']):
            continue
        reason = None
        if min(time, item['publicationMs']) <= decision:
            reason = 'not-after-decision'
        elif age < 0:
            reason = 'publication-after-receipt'
        elif age > c['maxQuoteAgeMs']:
            reason = 'stale'
        if reason:
            events.append(['skip', time, seq, reason])
            continue
        attempts += 1
        requested = remaining
        raw = [(integer(a['price'], pscale), integer(a['size'], qscale)) for a in item['asks']]
        ceiling = raw[0][0] * (10_000 + c['adverseCapBps'])
        eligible = [(p, max(0, q - consumed.get(p, 0))) for p, q in raw if p * 10_000 <= ceiling]
        if cap_available:
            eligible = [(p, q) for p, q in eligible if q > 0]
        fills = {}
        for price, size in eligible[:c['maxDepthLevels']]:
            take = min(size, requested - sum(fills.values()))
            if take:
                fills[price] = take
        filled = sum(fills.values())
        numerator = sum(p * q for p, q in fills.items())
        quote = ceildiv(numerator * MICRO, qscale * pscale)
        fee = ceildiv(numerator * ppm, qscale * pscale)
        if filled == 0:
            outcome = 'no-eligible-depth'
        elif quote + fee > cash:
            filled = quote = fee = 0
            outcome = 'insufficient-cash'
        else:
            remaining -= filled
            position += filled
            cash -= quote + fee
            for price, size in fills.items():
                consumed[price] = consumed.get(price, 0) + size
            outcome = 'filled' if not remaining else 'partial'
        events.append(['attempt', time, seq, str(requested), str(filled), str(quote), str(fee),
                       outcome, str(position), str(cash)])
    fresh = last is not None and end - last['publicationMs'] <= c['maxQuoteAgeMs']
    indicative = position * integer(last['bids'][0]['price'], pscale) * MICRO // (qscale * pscale) if position and fresh else None
    return {'trace': events, 'terminal': [str(position), str(cash), 'flat' if not position else
                                         'observed-within-freshness' if fresh else 'unknown',
                                         None if indicative is None else str(indicative)],
            'flat_equity': [c['capital']] * (1 + (end - start) // HOUR)}


def main(directory):
    inputs = json.loads((directory / 'inputs.json').read_text())
    actual = json.loads((directory / 'algory.json').read_text())
    report = {}
    for name, data in inputs.items():
        lane = actual[name]['fundedLong']
        actual_terminal = [lane['terminal'][k] for k in ('positionAtoms', 'cashMicros', 'markFreshness', 'indicativeBidValueMicros')]
        reference = oracle(data)
        available_cap = oracle(data, cap_available=True)
        got = projection(lane['events'])
        first_difference = next(({'index': i, 'raw_cap_oracle': x, 'algory': y} for i, (x, y) in
                                 enumerate(zip(reference['trace'], got)) if x != y), None)
        flat_expected = [str(integer(x, MICRO)) for x in reference['flat_equity']]
        assert [p['equityMicros'] for p in actual[name]['flat']['equityGrid']] == flat_expected
        assert available_cap['trace'] == got and available_cap['terminal'] == actual_terminal, name
        matched = got == reference['trace'] and actual_terminal == reference['terminal']
        assert matched == (name != 'depth_cap_discriminator'), name
        report[name] = {'raw_cap_exact': matched, 'available_cap_exact': True,
                        'first_difference': first_difference, 'oracle': reference,
                        'available_cap_oracle': available_cap}
    (directory / 'comparison.json').write_text(json.dumps(report, indent=2) + '\n')
    print(' compared cases:', ', '.join(report))


if __name__ == '__main__':
    main(Path(sys.argv[1]))
