import { env } from "../config/env.js";
import { hubspotFetch } from "./client.js";

interface AssociationsResponse {
  results: Array<{ toObjectId: number }>;
}

interface LeadBatchReadResponse {
  results: Array<{ id: string; properties: { hs_pipeline?: string | null; hs_pipeline_stage_category?: string | null } }>;
}

// Categoria da etapa do Lead no HubSpot: NEW e IN_PROGRESS são abertas; QUALIFIED e UNQUALIFIED são fechadas
// (Qualificado, No Show | Cancelado, Descartado, DSQ).
const ABERTAS = new Set(["NEW", "IN_PROGRESS"]);

/** Lead do pipeline SDR numa etapa aberta. */
export function isOpenSdrLead(props: { hs_pipeline?: string | null; hs_pipeline_stage_category?: string | null }, pipelineId: string): boolean {
  return props.hs_pipeline === pipelineId && ABERTAS.has(props.hs_pipeline_stage_category ?? "");
}

/**
 * O contato tem um Lead aberto no pipeline SDR? Decide se uma mensagem sem atendente (fluxo/robô da Poli)
 * é da pré-venda (decisão do Felipe, 2026-12-16).
 */
export async function hasOpenSdrLead(contactId: string): Promise<boolean> {
  const assoc = await hubspotFetch<AssociationsResponse>(`/crm/v4/objects/contacts/${contactId}/associations/leads`);
  const ids = assoc.results.map((r) => String(r.toObjectId));
  if (ids.length === 0) return false;
  const batch = await hubspotFetch<LeadBatchReadResponse>("/crm/v3/objects/leads/batch/read", {
    method: "POST",
    body: JSON.stringify({ properties: ["hs_pipeline", "hs_pipeline_stage_category"], inputs: ids.map((id) => ({ id })) }),
  });
  return batch.results.some((l) => isOpenSdrLead(l.properties, env.HUBSPOT_SDR_LEAD_PIPELINE_ID));
}
