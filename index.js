#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// ── Configuration ──────────────────────────────────────────────────────────────
// STORJ_NODES is a JSON array: [{"name":"node-1","url":"http://10.0.0.1:14002"}, ...]
const STORJ_NODES = JSON.parse(process.env.STORJ_NODES || "[]");

if (STORJ_NODES.length === 0) {
  console.error(
    'Error: STORJ_NODES env var required. Format: [{"name":"node-1","url":"http://host:port"}, ...]'
  );
  process.exit(1);
}

// ── HTTP Helper ────────────────────────────────────────────────────────────────

async function fetchJSON(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAllNodes(path) {
  const results = [];
  for (const node of STORJ_NODES) {
    try {
      const data = await fetchJSON(`${node.url}${path}`);
      results.push({ node: node.name, url: node.url, status: "ok", data });
    } catch (e) {
      results.push({ node: node.name, url: node.url, status: "error", error: e.message });
    }
  }
  return results;
}

// ── Formatters ─────────────────────────────────────────────────────────────────

function formatBytes(bytes) {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(2)} ${units[i]}`;
}

function centsToDollars(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

// ── MCP Server ─────────────────────────────────────────────────────────────────

const server = new McpServer({
  name: "mcp-storj",
  version: "1.0.0",
});

// ── Overview Tools ─────────────────────────────────────────────────────────────

server.tool(
  "list_nodes",
  "List all Storj storage nodes with status, disk usage, bandwidth, and version",
  {},
  async () => {
    const results = await fetchAllNodes("/api/sno/");
    const lines = results.map((r) => {
      if (r.status !== "ok") return `${r.node}|UNREACHABLE|${r.error}`;
      const d = r.data;
      return `${r.node}|online|v${d.version}|${d.upToDate ? 'current' : 'OUTDATED'}|disk:${formatBytes(d.diskSpace?.used||0)}/${formatBytes(d.diskSpace?.available||0)}|trash:${formatBytes(d.diskSpace?.trash||0)}|bw:${formatBytes(d.bandwidth?.used||0)}|quic:${d.quicStatus}`;
    });
    return { content: [{ type: "text", text: lines.join("\n") }] };
  }
);

server.tool(
  "node_details",
  "Get detailed information about a specific storage node including satellite connections",
  { name: z.string().describe("Node name as configured in STORJ_NODES") },
  async ({ name }) => {
    const node = STORJ_NODES.find(
      (n) => n.name.toLowerCase() === name.toLowerCase()
    );
    if (!node) {
      return {
        content: [
          {
            type: "text",
            text: `Node "${name}" not found. Available: ${STORJ_NODES.map((n) => n.name).join(", ")}`,
          },
        ],
      };
    }
    try {
      const [sno, satellites] = await Promise.all([
        fetchJSON(`${node.url}/api/sno/`),
        fetchJSON(`${node.url}/api/sno/satellites`),
      ]);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                node: node.name,
                nodeID: sno.nodeID,
                version: sno.version,
                upToDate: sno.upToDate,
                wallet: sno.wallet,
                diskSpace: sno.diskSpace,
                bandwidth: sno.bandwidth,
                lastPinged: sno.lastPinged,
                startedAt: sno.startedAt,
                quicStatus: sno.quicStatus,
                satellites: {
                  storageSummary: satellites.storageSummary,
                  bandwidthSummary: satellites.bandwidthSummary,
                  egressSummary: satellites.egressSummary,
                  ingressSummary: satellites.ingressSummary,
                  earliestJoinedAt: satellites.earliestJoinedAt,
                  audits: satellites.audits,
                },
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (e) {
      return { content: [{ type: "text", text: `Error fetching ${name}: ${e.message}` }] };
    }
  }
);

// ── Earnings Tools ─────────────────────────────────────────────────────────────

server.tool(
  "earnings_summary",
  "Get current and previous month earnings for all nodes",
  {},
  async () => {
    const results = await fetchAllNodes("/api/sno/estimated-payout");
    let totalCurrent = 0;
    let totalPrevious = 0;
    const lines = results.map((r) => {
      if (r.status !== "ok") return `${r.node}|ERROR`;
      const cur = r.data.currentMonth || {};
      const prev = r.data.previousMonth || {};
      totalCurrent += cur.payout || 0;
      totalPrevious += prev.payout || 0;
      return `${r.node}|cur:$${(cur.payout||0).toFixed(2)}(disk:$${(cur.diskSpacePayout||0).toFixed(2)},egress:$${(cur.egressBandwidthPayout||0).toFixed(2)},repair:$${(cur.egressRepairAuditPayout||0).toFixed(2)},held:$${(cur.held||0).toFixed(2)})|prev:$${(prev.payout||0).toFixed(2)}`;
    });
    lines.unshift(`TOTAL|cur:$${totalCurrent.toFixed(2)}|prev:$${totalPrevious.toFixed(2)}`);
    return { content: [{ type: "text", text: lines.join("\n") }] };
  }
);

// ── Disk & Bandwidth Tools ─────────────────────────────────────────────────────

server.tool(
  "disk_usage",
  "Get disk space usage across all storage nodes",
  {},
  async () => {
    const results = await fetchAllNodes("/api/sno/");
    let totalUsed = 0, totalAvail = 0, totalTrash = 0;
    const lines = results.map((r) => {
      if (r.status !== "ok") return `${r.node}|ERROR`;
      const ds = r.data.diskSpace || {};
      totalUsed += ds.used || 0;
      totalAvail += ds.available || 0;
      totalTrash += ds.trash || 0;
      const pct = (ds.used||0) + (ds.available||0) > 0 ? (((ds.used||0) / ((ds.used||0) + (ds.available||0))) * 100).toFixed(1) : '0';
      return `${r.node}|used:${formatBytes(ds.used||0)}|avail:${formatBytes(ds.available||0)}|trash:${formatBytes(ds.trash||0)}|${pct}%`;
    });
    lines.unshift(`TOTAL|used:${formatBytes(totalUsed)}|avail:${formatBytes(totalAvail)}|trash:${formatBytes(totalTrash)}`);
    return { content: [{ type: "text", text: lines.join("\n") }] };
  }
);

server.tool(
  "bandwidth_usage",
  "Get bandwidth consumption for all storage nodes",
  {},
  async () => {
    const results = await fetchAllNodes("/api/sno/satellites");
    const lines = results.map((r) => {
      if (r.status !== "ok") return `${r.node}|ERROR`;
      const d = r.data;
      return `${r.node}|egress:${formatBytes(d.egressSummary||0)}|ingress:${formatBytes(d.ingressSummary||0)}|total:${formatBytes(d.bandwidthSummary||0)}`;
    });
    return { content: [{ type: "text", text: lines.join("\n") }] };
  }
);

server.tool(
  "node_health",
  "Check audit scores, version status, and connectivity for all nodes",
  {},
  async () => {
    const [snoResults, satResults] = await Promise.all([
      fetchAllNodes("/api/sno/"),
      fetchAllNodes("/api/sno/satellites"),
    ]);
    const lines = snoResults.map((r, i) => {
      if (r.status !== "ok") return `${r.node}|UNREACHABLE`;
      const sno = r.data;
      const sat = satResults[i]?.data || {};
      const issues = [];
      if (!sno.upToDate) issues.push("OUTDATED");
      if (sno.quicStatus !== "OK" && sno.quicStatus !== "StatusOK") issues.push(`QUIC:${sno.quicStatus}`);
      const audits = sat.audits || [];
      for (const a of audits) {
        if ((a.auditScore||1) < 0.95) issues.push(`audit:${a.auditScore}`);
        if ((a.suspensionScore||1) < 0.95) issues.push(`suspend:${a.suspensionScore}`);
        if (a.onlineScore && a.onlineScore < 0.95) issues.push(`uptime:${a.onlineScore}`);
      }
      return `${r.node}|v${sno.version}|${issues.length === 0 ? 'HEALTHY' : issues.join(',')}`;
    });
    const allOk = lines.every(l => l.includes('HEALTHY'));
    lines.unshift(`OVERALL|${allOk ? 'ALL_HEALTHY' : 'ISSUES_FOUND'}`);
    return { content: [{ type: "text", text: lines.join("\n") }] };
  }
);

// ── Start ──────────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
