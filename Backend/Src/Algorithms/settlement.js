const nonZero = (value) => Number(value) !== 0;

const greedyTransfers = (balances) => {
  const creditors = balances.filter((entry) => entry.amountPaise > 0).map((entry) => ({ ...entry }));
  const debtors = balances.filter((entry) => entry.amountPaise < 0).map((entry) => ({ ...entry, amountPaise: -entry.amountPaise }));
  creditors.sort((a, b) => b.amountPaise - a.amountPaise);
  debtors.sort((a, b) => b.amountPaise - a.amountPaise);
  const transfers = [];
  let creditor = 0;
  let debtor = 0;
  while (creditor < creditors.length && debtor < debtors.length) {
    const amountPaise = Math.min(creditors[creditor].amountPaise, debtors[debtor].amountPaise);
    transfers.push({ from: debtors[debtor].userId, to: creditors[creditor].userId, amountPaise });
    creditors[creditor].amountPaise -= amountPaise;
    debtors[debtor].amountPaise -= amountPaise;
    if (creditors[creditor].amountPaise === 0) creditor += 1;
    if (debtors[debtor].amountPaise === 0) debtor += 1;
  }
  return transfers;
};

const subsetSums = (values) => {
  const sums = new Array(1 << values.length).fill(0);
  for (let mask = 1; mask < sums.length; mask += 1) {
    const bit = mask & -mask;
    const index = Math.log2(bit);
    sums[mask] = sums[mask ^ bit] + values[index];
  }
  return sums;
};

// Exact minimum-transfer partitioning. A zero-sum group of k people can be
// settled in k-1 transfers; maximizing disjoint zero-sum groups minimizes the total.
const exactGroups = (balances) => {
  const count = balances.length;
  const fullMask = (1 << count) - 1;
  const sums = subsetSums(balances.map((entry) => entry.amountPaise));
  const memo = new Map();

  const solve = (mask) => {
    if (mask === 0) return { groups: 0, subsets: [] };
    if (memo.has(mask)) return memo.get(mask);
    const firstBit = mask & -mask;
    let best = { groups: -Infinity, subsets: [] };
    for (let subset = mask; subset; subset = (subset - 1) & mask) {
      if (!(subset & firstBit) || sums[subset] !== 0) continue;
      const rest = solve(mask ^ subset);
      const candidate = { groups: rest.groups + 1, subsets: [subset, ...rest.subsets] };
      if (candidate.groups > best.groups) best = candidate;
    }
    memo.set(mask, best);
    return best;
  };

  return solve(fullMask).subsets.map((mask) => balances.filter((_, index) => mask & (1 << index)));
};

export const minimizeTransfers = (entries) => {
  const balances = entries.filter((entry) => nonZero(entry.amountPaise));
  const total = balances.reduce((sum, entry) => sum + Number(entry.amountPaise), 0);
  if (total !== 0) throw new Error("Settlement balances must sum to zero paise.");
  if (balances.length <= 1) return { algorithm: "exact-bitmask-dp", transfers: [] };
  if (balances.length > 12) return { algorithm: "greedy", transfers: greedyTransfers(balances) };
  return {
    algorithm: "exact-bitmask-dp",
    transfers: exactGroups(balances).flatMap((group) => greedyTransfers(group)),
  };
};
