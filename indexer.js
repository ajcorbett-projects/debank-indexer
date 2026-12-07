import fs from "fs";
import path from "path";
import http from "http";
import { fileURLToPath } from "url";
import { JsonRpcProvider, Contract, formatUnits } from "ethers";
import "dotenv/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_FILE = path.join(__dirname, "history.json");

const DEBANK_ADDRESS = "0xaA74b64E7cF72D9989824C1994EC6be5B0e9DE14";
// Public Base Sepolia RPC allows 500-block eth_getLogs chunks for free historical catch-up
const HISTORY_RPC_URL = "https://sepolia.base.org";
// Your Alchemy RPC handles live real-time block-by-block listening
const LIVE_RPC_URL = process.env.BASE_SEPOLIA_RPC_URL || HISTORY_RPC_URL;

const DEBANK_ABI = [
  "event Deposited(address indexed user, uint256 assets, uint256 shares)",
  "event Withdrawn(address indexed user, uint256 assets, uint256 shares)",
  "event Transferred(address indexed from, address indexed to, uint256 shares)",
];

function getDeploymentBlock() {
  try {
    const receiptPath = path.join(
      process.env.HOME,
      "smart-contracts/broadcast/Deploy.s.sol/84532/run-latest.json"
    );
    const receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
    const txReceipt = receipt.receipts?.[0];
    if (txReceipt?.blockNumber) {
      return Number(txReceipt.blockNumber);
    }
  } catch {
    // Fallback if broadcast file isn't found
  }
  return 0;
}

function loadDb() {
  if (fs.existsSync(DB_FILE)) {
    return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  }
  return { lastSyncedBlock: 0, events: [] };
}

function saveDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function addUniqueEvent(db, newEvent) {
  const exists = db.events.some(
    (e) => e.txHash === newEvent.txHash && e.type === newEvent.type
  );
  if (!exists) {
    db.events.push(newEvent);
  }
}

async function syncEvents() {
  const provider = new JsonRpcProvider(HISTORY_RPC_URL);
  const bank = new Contract(DEBANK_ADDRESS, DEBANK_ABI, provider);

  const db = loadDb();
  const deployBlock = getDeploymentBlock();
  const latestBlock = await provider.getBlockNumber();

  //let startBlock = db.lastSyncedBlock > 0 ? db.lastSyncedBlock + 1 : deployBlock;
  let startBlock = db.lastSyncedBlock > 0 ? db.lastSyncedBlock + 1 : Math.max(0, latestBlock - 600);
  if (startBlock === 0) startBlock = Math.max(0, latestBlock - 2000);

  if (startBlock > latestBlock) {
    console.log(`Already up to date at block ${latestBlock}.`);
    return db;
  }

  console.log(`Scanning blocks ${startBlock} -> ${latestBlock} in 500-block chunks...`);
  const CHUNK_SIZE = 150;

  for (let from = startBlock; from <= latestBlock; from += CHUNK_SIZE) {
    const to = Math.min(from + CHUNK_SIZE - 1, latestBlock);

    const [depLogs, withLogs, trfLogs] = await Promise.all([
      bank.queryFilter(bank.filters.Deposited(), from, to),
      bank.queryFilter(bank.filters.Withdrawn(), from, to),
      bank.queryFilter(bank.filters.Transferred(), from, to),
    ]);

    for (const l of depLogs) {
      addUniqueEvent(db, {
        type: "Deposit",
        user: l.args.user,
        counterparty: "Aave V3 Pool",
        amount: `+${Number(formatUnits(l.args.assets, 6)).toFixed(6)} USDC`,
        blockNumber: l.blockNumber,
        txHash: l.transactionHash,
      });
    }

    for (const l of withLogs) {
      addUniqueEvent(db, {
        type: "Withdraw",
        user: l.args.user,
        counterparty: "User Wallet",
        amount: `-${Number(formatUnits(l.args.assets, 6)).toFixed(6)} USDC`,
        blockNumber: l.blockNumber,
        txHash: l.transactionHash,
      });
    }

    for (const l of trfLogs) {
      addUniqueEvent(db, {
        type: "Transfer",
        user: l.args.from,
        counterparty: l.args.to,
        amount: `${Number(formatUnits(l.args.shares, 6)).toFixed(6)} shares`,
        blockNumber: l.blockNumber,
        txHash: l.transactionHash,
      });
    }

    db.lastSyncedBlock = to;
    saveDb(db);
  }

  console.log(`Sync complete! Total indexed events: ${db.events.length}`);
  return db;
}

// Listen live for new events as blocks are mined (1-block polling fits Alchemy Free tier)
function startLiveListener() {
  const liveProvider = new JsonRpcProvider(LIVE_RPC_URL);
  liveProvider.pollingInterval = 4000;
  const liveBank = new Contract(DEBANK_ADDRESS, DEBANK_ABI, liveProvider);

  liveBank.on("Deposited", (user, assets, shares, event) => {
    const db = loadDb();
    addUniqueEvent(db, {
      type: "Deposit",
      user,
      counterparty: "Aave V3 Pool",
      amount: `+${Number(formatUnits(assets, 6)).toFixed(6)} USDC`,
      blockNumber: event.log.blockNumber,
      txHash: event.log.transactionHash,
    });
    db.lastSyncedBlock = Math.max(db.lastSyncedBlock, event.log.blockNumber);
    saveDb(db);
    console.log(`Live Deposit indexed: +${formatUnits(assets, 6)} USDC`);
  });

  liveBank.on("Withdrawn", (user, assets, shares, event) => {
    const db = loadDb();
    addUniqueEvent(db, {
      type: "Withdraw",
      user,
      counterparty: "User Wallet",
      amount: `-${Number(formatUnits(assets, 6)).toFixed(6)} USDC`,
      blockNumber: event.log.blockNumber,
      txHash: event.log.transactionHash,
    });
    db.lastSyncedBlock = Math.max(db.lastSyncedBlock, event.log.blockNumber);
    saveDb(db);
    console.log(`Live Withdraw indexed: -${formatUnits(assets, 6)} USDC`);
  });

  liveBank.on("Transferred", (from, to, shares, event) => {
    const db = loadDb();
    addUniqueEvent(db, {
      type: "Transfer",
      user: from,
      counterparty: to,
      amount: `${Number(formatUnits(shares, 6)).toFixed(6)} shares`,
      blockNumber: event.log.blockNumber,
      txHash: event.log.transactionHash,
    });
    db.lastSyncedBlock = Math.max(db.lastSyncedBlock, event.log.blockNumber);
    saveDb(db);
    console.log(`Live Transfer indexed: ${formatUnits(shares, 6)} shares`);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/api/events") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(loadDb()));
    return;
  }
  if (req.url === "/api/history") {
    const db = await syncEvents();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(db));
    return;
  }

  const db = loadDb();
  const rows = [...db.events]
    .sort((a, b) => b.blockNumber - a.blockNumber)
    .map(
      (e) => `
      <tr>
        <td><strong>${e.type}</strong></td>
        <td><code>${e.user.slice(0, 6)}...${e.user.slice(-4)}</code></td>
        <td><code>${e.counterparty.startsWith("0x") ? e.counterparty.slice(0, 6) + "..." + e.counterparty.slice(-4) : e.counterparty}</code></td>
        <td style="color:${e.amount.startsWith("-") ? "#f87171" : "#10b981"}">${e.amount}</td>
        <td>${e.blockNumber}</td>
        <td><a href="https://basescan.org{e.txHash}" target="_blank">BaseScan ↗</a></td>
      </tr>`
    )
    .join("");

  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(`<!DOCTYPE html>
  <html>
  <head>
    <title>DeBank On-Chain Ledger</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; padding: 2rem; max-width: 960px; margin: auto; }
      table { width: 100%; border-collapse: collapse; background: #1e293b; border-radius: 10px; overflow: hidden; }
      th, td { padding: 0.85rem 1rem; border-bottom: 1px solid #334155; text-align: left; }
      th { color: #94a3b8; }
      a { color: #38bdf8; text-decoration: none; }
      .top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.5rem; }
      button { background: #2563eb; color: white; border: none; padding: 0.6rem 1.1rem; border-radius: 8px; cursor: pointer; font-weight: 600; }
    </style>
  </head>
  <body>
    <div class="top">
      <div>
        <h1>DeBank On-Chain Event Indexer</h1>
        <p style="color:#94a3b8">Contract: ${DEBANK_ADDRESS} • Indexed up to block ${db.lastSyncedBlock}</p>
      </div>
      <button onclick="fetch('/api/history').then(() => location.reload())">Sync New Blocks</button>
    </div>
    <table>
      <thead><tr><th>Event</th><th>User</th><th>To / Destination</th><th>Amount</th><th>Block</th><th>Receipt</th></tr></thead>
      <tbody>${rows || "<tr><td colspan='6'>No events found yet.</td></tr>"}</tbody>
    </table>
  </body>
  </html>`);
});

await syncEvents();
startLiveListener();
server.listen(3001, () => {
  console.log("Indexer viewer running at http://localhost:3001");
});
