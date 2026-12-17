import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const BLOCKED_SEVERITIES = new Set(["high", "critical"]);

/**
 * Extract advisory entries from `npm audit --json` output across npm v7+ format.
 */
function extractAdvisories(auditReport) {
  const vulnerabilities = auditReport?.vulnerabilities ?? {};
  const advisories = [];

  for (const [pkgName, info] of Object.entries(vulnerabilities)) {
    const viaList = Array.isArray(info?.via) ? info.via : [];
    for (const via of viaList) {
      if (via && typeof via === "object" && via.url) {
        const id = String(via.source ?? via.url);
        advisories.push({
          id,
          package: via.name ?? pkgName,
          severity: String(
            via.severity ?? info.severity ?? "unknown",
          ).toLowerCase(),
          title: via.title ?? "Unknown advisory",
          url: via.url,
        });
      }
    }

    if (viaList.every((v) => typeof v === "string") && info?.severity) {
      advisories.push({
        id: `pkg:${pkgName}`,
        package: pkgName,
        severity: String(info.severity).toLowerCase(),
        title: `Transitive vulnerability in ${pkgName}`,
        url: "",
      });
    }
  }

  return advisories;
}

/**
 * Evaluate `npm audit --json` output against an allowlist of accepted advisories.
 */
export function evaluateAuditReport(
  auditReport,
  allowlist = [],
  now = new Date(),
) {
  const advisories = extractAdvisories(auditReport);
  const allowMap = new Map(allowlist.map((entry) => [String(entry.id), entry]));

  const allowed = [];
  const expired = [];
  const unallowlisted = [];

  for (const adv of advisories) {
    if (!BLOCKED_SEVERITIES.has(adv.severity)) {
      continue;
    }

    const entry = allowMap.get(adv.id);
    if (!entry) {
      unallowlisted.push(adv);
      continue;
    }

    const expiry = new Date(entry.expiresAt);
    if (Number.isNaN(expiry.getTime()) || expiry <= now) {
      expired.push({
        ...adv,
        expiresAt: entry.expiresAt,
        reason: entry.reason,
      });
      continue;
    }

    allowed.push({ ...adv, expiresAt: entry.expiresAt, reason: entry.reason });
  }

  return {
    ok: unallowlisted.length === 0 && expired.length === 0,
    allowed,
    expired,
    unallowlisted,
  };
}

function main() {
  const allowlistPath = path.resolve(
    process.cwd(),
    "config/audit-allowlist.json",
  );
  const rawAllowlist = fs.existsSync(allowlistPath)
    ? (JSON.parse(fs.readFileSync(allowlistPath, "utf8")).allowlist ?? [])
    : [];

  const res = spawnSync("npm", ["audit", "--json"], {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });

  if (!res.stdout) {
    console.error("Failed to run npm audit --json:", res.stderr);
    process.exit(1);
  }

  const report = JSON.parse(res.stdout);
  const result = evaluateAuditReport(report, rawAllowlist);

  if (result.allowed.length > 0) {
    console.log(
      `Allowlisted high/critical advisories (${result.allowed.length}):`,
    );
    for (const a of result.allowed) {
      console.log(
        `  - [${a.severity}] ${a.id} (${a.package}) expires ${a.expiresAt}: ${a.reason}`,
      );
    }
  }

  if (result.expired.length > 0) {
    console.error(`Expired allowlist advisories (${result.expired.length}):`);
    for (const a of result.expired) {
      console.error(
        `  - [${a.severity}] ${a.id} (${a.package}) expired ${a.expiresAt}`,
      );
    }
  }

  if (result.unallowlisted.length > 0) {
    console.error(
      `Unallowlisted high/critical advisories (${result.unallowlisted.length}):`,
    );
    for (const a of result.unallowlisted) {
      console.error(`  - [${a.severity}] ${a.id} (${a.package}): ${a.title}`);
    }
  }

  if (!result.ok) {
    process.exit(1);
  }

  console.log(
    "npm audit check passed (no unallowlisted high/critical advisories).",
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
