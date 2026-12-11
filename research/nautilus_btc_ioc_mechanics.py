"""Offline Nautilus IOC comparison worker for fixed BTC book observations."""

import json
import sys
from decimal import Decimal
from pathlib import Path

import nautilus_trader
from nautilus_trader.backtest import BacktestEngine, BacktestEngineConfig
from nautilus_trader.common import LoggerConfig, LogLevel
from nautilus_trader.execution import FixedFeeModel
from nautilus_trader.model import (
    AccountType, BookAction, BookOrder, BookType, CryptoPerpetual, Currency, InstrumentId,
    Money, OmsType, OrderBookDelta, OrderBookDeltas, OrderSide, Price, Quantity,
    RecordFlag, StrategyId, Symbol, TimeInForce, Venue,
)
from nautilus_trader.trading import Strategy, StrategyConfig

VERSION = "2.0.0rc9"


def exact_units(value, decimals):
    scaled = value * (10 ** decimals)
    if scaled != scaled.to_integral_value():
        raise ValueError("Nautilus returned an amount outside the fixed market precision")
    return int(scaled)


def price(ticks):
    return Price.from_str(f"{ticks // 10}.{ticks % 10}")


def quantity(lots):
    return Quantity.from_str(f"{lots // 100_000}.{lots % 100_000:05}")


class IocProbe(Strategy):
    def __init__(self, config):
        super().__init__(config)
        self.client_id = None
        self.fills = []

    def on_start(self):
        self.subscribe_book_deltas(self.instrument_id, BookType.L2_MBP)

    def on_book_deltas(self, deltas):
        if self.client_id is not None:
            raise RuntimeError("Expected one captured book event per IOC probe")
        order = self.order_factory.limit(
            self.instrument_id, self.side, quantity(self.lots), price(self.collar_ticks), time_in_force=TimeInForce.IOC,
        )
        self.client_id = order.client_order_id
        self.submit_order(order)

    def on_order_filled(self, event):
        if event.client_order_id != self.client_id or event.commission.currency.code != "USDC":
            raise RuntimeError("Unexpected Nautilus execution identity")
        self.fills.append({
            "priceTicks": exact_units(event.last_px.as_decimal(), 1),
            "lots": exact_units(event.last_qty.as_decimal(), 5),
            "feeMicros": str(exact_units(event.commission.as_decimal(), 6)),
            "eventNs": str(event.ts_event),
            "receivedNs": str(event.ts_init),
        })


def simulate(request):
    observed = request["book"]
    ts_init = observed["receiptMs"] * 1_000_000
    ts_event = observed["publicationMs"] * 1_000_000
    venue = Venue("ALGORY")
    instrument_id = InstrumentId(Symbol("BTC-PERP"), venue)
    cash = Currency.from_str("USDC")
    instrument = CryptoPerpetual(
        instrument_id, Symbol("BTC"), Currency.from_str("BTC"), cash, cash, False,
        1, 5, price(1), quantity(1), ts_event, ts_init,
    )
    buying = request["side"] == "buy"
    strategy = IocProbe(StrategyConfig(strategy_id=StrategyId("IocProbe-001"), log_events=False, log_commands=False))
    strategy.instrument_id = instrument_id
    strategy.side = OrderSide.BUY if buying else OrderSide.SELL
    strategy.lots = request["lots"]
    strategy.collar_ticks = request["collarTicks"]
    engine = BacktestEngine(BacktestEngineConfig(
        run_analysis=False, bypass_logging=True, logging=LoggerConfig(stdout_level=LogLevel.OFF, bypass_logging=True),
    ))
    try:
        engine.add_venue(
            venue, OmsType.NETTING, AccountType.MARGIN, [Money.from_str("1000000 USDC")],
            base_currency=cash, fee_model=FixedFeeModel(Money.from_str("0 USDC")), book_type=BookType.L2_MBP,
        )
        engine.add_instrument(instrument)
        sequence = observed["nonce"]
        deltas = [OrderBookDelta.clear(instrument_id, sequence, ts_event, ts_init)]
        levels = [(OrderSide.BUY, row) for row in observed["bids"]] + [(OrderSide.SELL, row) for row in observed["asks"]]
        for i, (side, row) in enumerate(levels, start=1):
            flags = RecordFlag.F_SNAPSHOT.value
            if i == len(levels):
                flags |= RecordFlag.F_LAST.value
            deltas.append(OrderBookDelta(
                instrument_id, BookAction.ADD, BookOrder(side, price(row["priceTicks"]), quantity(row["lots"]), i),
                flags, sequence, ts_event, ts_init,
            ))
        engine.add_data([OrderBookDeltas(instrument_id, deltas)])
        engine.add_strategy(strategy)
        engine.run()
        if strategy.client_id is None:
            raise RuntimeError("Nautilus did not submit the isolated IOC request")
        order = engine.cache.order(strategy.client_id)
        if order is None:
            raise RuntimeError("Nautilus lost the submitted order")
        filled = exact_units(order.filled_qty.as_decimal(), 5)
        if filled != sum(fill["lots"] for fill in strategy.fills):
            raise RuntimeError("Nautilus event quantities differ from the order cache")
        return {
            "id": request["id"],
            "status": order.status.name,
            "filledLots": filled,
            "positionLots": exact_units(sum((position.signed_qty for position in engine.cache.positions()), Decimal(0)), 5),
            "fills": strategy.fills,
        }
    finally:
        engine.dispose()


def run(path, output):
    if nautilus_trader.__version__ != VERSION or sys.version_info[:3] != (3, 13, 17):
        raise RuntimeError("The pinned Nautilus and CPython versions are required")
    packet_file = Path(path)
    with packet_file.open("rb") as stream:
        content = stream.read(128 * 1024 + 1)
    if len(content) > 128 * 1024:
        raise ValueError("The IOC request packet exceeded its byte limit")
    packet = json.loads(content)
    if packet["schema"] != "algory-btc-ioc-mechanics-worker-v1" or not 1 <= len(packet["probes"]) <= 72:
        raise ValueError("Invalid IOC request packet")
    a = {"schema": "algory-btc-ioc-mechanics-nautilus-v1", "engine": VERSION,
         "rows": [simulate(request) for request in packet["probes"]]}
    with Path(output).open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(a, stream, ensure_ascii=True, sort_keys=True, separators=(",", ":"))
        stream.write("\n")


if __name__ == "__main__":
    run(*sys.argv[1:])
