import type { AnyMcpToolDefinition } from "../tool-definition";
import { pageTools } from "./pages";
import { pageTemplateTools } from "./templates";
import { pageStructureTools } from "./page-structure";
import { funnelTools } from "./funnels";
import { funnelStepTools } from "./funnel-steps";
import { catalogTools } from "./catalog";
import { reportingTools } from "./reporting";
import { domainTools } from "./domains";
import { domainFileTools } from "./domain-files";
import { syncTools } from "./sync";
import { monitoringTools } from "./monitoring";
import { probeTools } from "./probes";
import { auditTools } from "./audit";

// Deliberately SDK-free: the REST bridge imports this table, and pulling
// @modelcontextprotocol/server in here would drag the SDK into every /api/v1.1 route bundle.
export interface ToolGroup {
  label: string;
  tools: AnyMcpToolDefinition[];
}

export function toolGroups(): ToolGroup[] {
  return [
    { label: "Funnels", tools: funnelTools() },
    { label: "Funnel steps", tools: funnelStepTools() },
    { label: "Pages", tools: pageTools() },
    { label: "Page templates", tools: pageTemplateTools() },
    { label: "Page structure", tools: pageStructureTools() },
    { label: "Catalog", tools: catalogTools() },
    { label: "Reporting", tools: reportingTools() },
    { label: "Domains", tools: domainTools() },
    { label: "Domain files", tools: domainFileTools() },
    { label: "Sync", tools: syncTools() },
    { label: "Monitoring", tools: monitoringTools() },
    { label: "Probes", tools: probeTools() },
    { label: "Audit", tools: auditTools() },
  ];
}

export function allToolDefinitions(): AnyMcpToolDefinition[] {
  return toolGroups().flatMap((g) => g.tools);
}
