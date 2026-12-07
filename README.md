# DeBank Indexer — Real-Time Base Sepolia Event Listener

A lightweight, zero-framework **Node.js** blockchain event indexer built with **ethers.js (v6)**. Monitors the verified [`DeBank`](https://basescan.org) smart contract on Base Sepolia, persists decoded `Deposited`, `Withdrawn`, and `Transferred` events to a local JSON ledger (`history.json`), and serves both a standalone HTML ledger viewer and a CORS-enabled REST API.

## Architecture
* **Chunked Catch-Up Sync:** Queries recent blocks via `eth_getLogs` in safe 150-block chunks to stay within public RPC rate limits.
* **Real-Time Block Polling:** Listens live to `Deposited`, `Withdrawn`, and `Transferred` contract events via Alchemy RPC and deduplicates transactions automatically.
* **Built-In HTTP Server (`Port 3001`):**
  * `GET /` — Standalone dark-mode HTML transaction ledger with BaseScan links.
  * `GET /api/events` — Fast, CORS-enabled JSON endpoint consumed by `debank-ui`.
  * `GET /api/history` — Triggers an on-demand block sync and returns updated JSON.

## Quick Start

```bash
# Install dependencies
npm install

# Configure your Base Sepolia RPC URL in .env
echo 'BASE_SEPOLIA_RPC_URL="https://alchemy.com"' > .env

# Start the indexer and HTTP server (http://localhost:3001)
node indexer.js
```
