import fs from "fs";
import { JsonRpcProvider, Contract, formatUnits } from "ethers";

const provider = new JsonRpcProvider("https://sepolia.base.org");
const bank = new Contract(
  "0xaA74b64E7cF72D9989824C1994EC6be5B0e9DE14",
  [
    "event Deposited(address indexed user, uint256 assets, uint256 shares)",
    "event Withdrawn(address indexed user, uint256 assets, uint256 shares)",
    "event Transferred(address indexed from, address indexed to, uint256 shares)"
  ],
  provider
);

const db = JSON.parse(fs.readFileSync("history.json", "utf8"));
const start = 65602367;
const end = 65839447;

console.log(`Backfilling blocks ${start} -> ${end}...`);
for (let from = start; from <= end; from += 150) {
  const to = Math.min(from + 149, end);
  const logs = await bank.queryFilter(bank.filters.Deposited(), from, to);
  for (const l of logs) {
    const exists = db.events.some(e => e.txHash === l.transactionHash);
    if (!exists) {
      db.events.push({
        type: "Deposit",
        user: l.args.user,
        counterparty: "Aave V3 Pool",
        amount: `+${Number(formatUnits(l.args.assets, 6)).toFixed(6)} USDC`,
        blockNumber: l.blockNumber,
        txHash: l.transactionHash
      });
      console.log(`Found earlier Deposit: +${formatUnits(l.args.assets, 6)} USDC at block ${l.blockNumber}`);
    }
  }
}
fs.writeFileSync("history.json", JSON.stringify(db, null, 2));
console.log(`Backfill complete! Total events in history.json: ${db.events.length}`);
