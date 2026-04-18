# mcp-storj

A lightweight [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for monitoring Storj storage nodes. Connects to your storagenode dashboard APIs via HTTP and exposes structured tools for earnings tracking, disk monitoring, and health checks.

## Features

| Tool | Description |
|------|-------------|
| `list_nodes` | List all nodes with status, disk usage, bandwidth, version |
| `node_details` | Detailed info for a specific node including satellite data |
| `earnings_summary` | Current and previous month earnings with payout breakdown |
| `disk_usage` | Disk space used/available/trash across all nodes |
| `bandwidth_usage` | Egress/ingress bandwidth per node |
| `node_health` | Audit scores, version status, QUIC connectivity |

## Requirements

- **Node.js** >= 18
- Storj storagenode dashboard API accessible (default port `14002`)
- No SSH or special credentials needed — uses the public dashboard API

## Installation

### Zero-install (recommended)

No clone needed — use directly from GitHub via `npx`:

```json
"command": ["npx", "-y", "github:wongt/mcp-storj"]
```

### From source

```bash
git clone https://github.com/wongt/mcp-storj.git
cd mcp-storj
npm install
```

## Configuration

Configuration is via a single environment variable:

| Variable | Required | Description |
|----------|----------|-------------|
| `STORJ_NODES` | ✅ | JSON array of node definitions |

### Node format

```json
[
  {"name": "node-1", "url": "http://10.0.0.1:14002"},
  {"name": "node-2", "url": "http://10.0.0.1:14003"},
  {"name": "node-3", "url": "http://10.0.0.2:14002"}
]
```

## Usage

### Standalone

```bash
STORJ_NODES='[{"name":"node-1","url":"http://10.0.0.1:14002"}]' node index.js
```

### With OpenCode

Add to your `opencode.json`:

```json
{
  "mcp": {
    "storj": {
      "type": "local",
      "command": ["npx", "-y", "github:wongt/mcp-storj"],
      "environment": {
        "STORJ_NODES": "[{\"name\":\"node-1\",\"url\":\"http://10.0.0.1:14002\"},{\"name\":\"node-2\",\"url\":\"http://10.0.0.1:14003\"}]"
      },
      "enabled": true,
      "timeout": 30000
    }
  }
}
```

### With Claude Desktop

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "storj": {
      "command": "node",
      "args": ["/path/to/mcp-storj/index.js"],
      "env": {
        "STORJ_NODES": "[{\"name\":\"node-1\",\"url\":\"http://10.0.0.1:14002\"}]"
      }
    }
  }
}
```

## How It Works

```
┌─────────────┐    stdio/mcp    ┌─────────────┐     HTTP      ┌──────────────┐
│  MCP Client │ ──────────────  │  mcp-storj  │ ────────────  │  Dashboard   │
│  (OpenCode) │                 │   server    │  /api/sno/*   │  API (14002) │
└─────────────┘                 └─────────────┘               └──────────────┘
```

The MCP server queries each storagenode's built-in dashboard API (the same API that serves the web UI at `http://node:14002`). All responses are structured JSON, optimized for LLM parsing.

**No SSH, no API keys, no credentials** — the dashboard API is unauthentiated by design (Storj nodes are meant to be self-monitored).

## Example Output

### `list_nodes`

```json
[
  {
    "node": "node-1",
    "nodeID": "1wQMU...",
    "status": "online",
    "version": "v1.148.3",
    "upToDate": true,
    "diskSpace": {
      "used": "626.93 GB",
      "available": "1.11 TB",
      "trash": "2.14 GB"
    },
    "lastPinged": "2026-04-18T12:00:00Z"
  }
]
```

### `earnings_summary`

```json
{
  "totalCurrentMonth": "$43.57",
  "totalPreviousMonth": "$52.30",
  "nodes": [
    {
      "node": "node-1",
      "currentMonth": {
        "payout": "$7.26",
        "diskSpacePayout": "$4.34",
        "egressPayout": "$1.80",
        "repairPayout": "$0.39"
      }
    }
  ]
}
```

## License

MIT
