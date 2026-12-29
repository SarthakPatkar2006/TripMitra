import test from "node:test";
import assert from "node:assert/strict";
import { minimizeTransfers } from "../Src/Algorithms/settlement.js";

test("exact settlement reconciles integer-paise balances", () => {
  const balances = [
    { userId: "a", amountPaise: 5000 },
    { userId: "b", amountPaise: -2000 },
    { userId: "c", amountPaise: -3000 },
  ];
  const result = minimizeTransfers(balances);
  assert.equal(result.algorithm, "exact-bitmask-dp");
  assert.equal(result.transfers.length, 2);
  const reconciled = new Map(balances.map((entry) => [entry.userId, entry.amountPaise]));
  for (const transfer of result.transfers) {
    reconciled.set(transfer.from, reconciled.get(transfer.from) + transfer.amountPaise);
    reconciled.set(transfer.to, reconciled.get(transfer.to) - transfer.amountPaise);
  }
  assert.deepEqual([...reconciled.values()], [0, 0, 0]);
});

test("large groups use a deterministic greedy fallback", () => {
  const balances = [{ userId: "creditor", amountPaise: 1200 }];
  for (let index = 0; index < 12; index += 1) balances.push({ userId: `d${index}`, amountPaise: -100 });
  const result = minimizeTransfers(balances);
  assert.equal(result.algorithm, "greedy");
  assert.equal(result.transfers.length, 12);
});
