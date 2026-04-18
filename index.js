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
  "List all Storj storage nodes with status, disk usage, bandwidth, earnings, and version",
  {},
  async () => {
    const results = await fetchAllNodes("/api/sno/");
    const summary = results.map((r) => {
      if (r.status !== "ok") return { node: r.node, status: "unreachable", error: r.error };
      const d = r.data;
      return {
        node: r.node,
        nodeID: d.nodeID,
        status: "online",
        version: d.version,
        upToDate: d.upToDate,
        wallet: d.wallet,
        diskSpace: {
          used: formatBytes(d.diskSpace?.used || 0),
          available: formatBytes(d.diskSpace?.available || 0),
          trash: formatBytes(d.diskSpace?.trash || 0),
          overused: d.diskSpace?.overused || 0,
        },
        bandwidth: {
          used: formatBytes(d.bandwidth?.used || 0),
        },
        lastPinged: d.lastPinged,
        startedAt: d.startedAt,
        quicStatus: d.quicStatus,
      };
    });
    return { content: [{ type: "text", text: JSON.stringify(summary, null, 2) }] };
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
  "Get current and previous month earnings for all nodes with payout breakdown",
  {},
  async () => {
    const results = await fetchAllNodes("/api/sno/estimated-payout");
    let totalCurrent = 0;
    let totalPrevious = 0;

    const perNode = results.map((r) => {
      if (r.status !== "ok") return { node: r.node, status: "error", error: r.error };
      const d = r.data;
      const current = d.currentMonth || {};
      const previous = d.previousMonth || {};
      totalCurrent += current.payout || 0;
      totalPrevious += previous.payout || 0;

      return {
        node: r.node,
        currentMonth: {
          payout: `$${(current.payout || 0).toFixed(2)}`,
          held: `$${(current.held || 0).toFixed(2)}`,
          diskSpacePayout: `$${(current.diskSpacePayout || 0).toFixed(2)}`,
          egressPayout: `$${(current.egressBandwidthPayout || 0).toFixed(2)}`,
          repairPayout: `$${(current.egressRepairAuditPayout || 0).toFixed(2)}`,
        },
        previousMonth: {
          payout: `$${(previous.payout || 0).toFixed(2)}`,
        },
      };
    });

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              totalCurrentMonth: `$${totalCurrent.toFixed(2)}`,
              totalPreviousMonth: `$${totalPrevious.toFixed(2)}`,
              nodes: perNode,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

// ── Disk & Bandwidth Tools ─────────────────────────────────────────────────────

server.tool(
  "disk_usage",
  "Get disk space usage across all storage nodes",
  {},
  async () => {
    const results = await fetchAllNodes("/api/sno/");
    let totalUsed = 0;
    let totalAvail = 0;
    let totalTrash = 0;

    const perNode = results.map((r) => {
      if (r.status !== "ok") return { node: r.node, status: "error" };
      const ds = r.data.diskSpace || {};
      totalUsed += ds.used || 0;
      totalAvail += ds.available || 0;
      totalTrash += ds.trash || 0;
      return {
        node: r.node,
        used: formatBytes(ds.used || 0),
        available: formatBytes(ds.available || 0),
        trash: formatBytes(ds.trash || 0),
        usedPercent: ds.available > 0
          ? `${(((ds.used || 0) / ((ds.used || 0) + (ds.available || 0))) * 100).toFixed(1)}%`
          : "N/A",
      };
    });

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              total: {
                used: formatBytes(totalUsed),
                available: formatBytes(totalAvail),
                trash: formatBytes(totalTrash),
              },
              nodes: perNode,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

server.tool(
  "bandwidth_usage",
  "Get bandwidth consumption for all storage nodes",
  {},
  async () => {
    const results = await fetchAllNodes("/api/sno/satellites");
    const perNode = results.map((r) => {
      if (r.status !== "ok") return { node: r.node, status: "error" };
      const d = r.data;
      return {
        node: r.node,
        egress: formatBytes(d.egressSummary || 0),
        ingress: formatBytes(d.ingressSummary || 0),
        totalBandwidth: formatBytes(d.bandwidthSummary || 0),
      };
    });
    return { content: [{ type: "text", text: JSON.stringify(perNode, null, 2) }] };
  }
);

// ── Health Tool ────────────────────────────────────────────────────────────────

server.tool(
  "node_health",
  "Check audit scores, version status, and connectivity for all nodes",
  {},
  async () => {
    const [snoResults, satResults] = await Promise.all([
      fetchAllNodes("/api/sno/"),
      fetchAllNodes("/api/sno/satellites"),
    ]);

    const health = snoResults.map((r, i) => {
      if (r.status !== "ok") return { node: r.node, status: "unreachable", error: r.error };
      const sno = r.data;
      const sat = satResults[i]?.data || {};

      const issues = [];
      if (!sno.upToDate) issues.push("outdated version");
      if (sno.quicStatus !== "OK" && sno.quicStatus !== "StatusOK")
        issues.push(`QUIC: ${sno.quicStatus}`);

      // Check audit scores
      const audits = sat.audits || [];
      for (const audit of audits) {
        if ((audit.auditScore || 1) < 0.95)
          issues.push(`low audit score: ${audit.auditScore} on ${audit.satelliteName || "unknown"}`);
        if ((audit.suspensionScore || 1) < 0.95)
          issues.push(`suspension risk: ${audit.suspensionScore}`);
        if (audit.onlineScore && audit.onlineScore < 0.95)
          issues.push(`low uptime: ${audit.onlineScore}`);
      }

      return {
        node: r.node,
        nodeID: sno.nodeID?.substring(0, 12) + "...",
        version: sno.version,
        upToDate: sno.upToDate,
        quicStatus: sno.quicStatus,
        lastPinged: sno.lastPinged,
        auditCount: audits.length,
        healthy: issues.length === 0,
        issues: issues.length > 0 ? issues : undefined,
      };
    });

    const allHealthy = health.every((h) => h.healthy);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            { overallHealthy: allHealthy, nodes: health },
            null,
            2
          ),
        },
      ],
    };
  }
);

// ── Start ──────────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
