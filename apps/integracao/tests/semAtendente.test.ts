import { beforeEach, describe, expect, it, vi } from "vitest";
import sent from "./fixtures/sent.json" with { type: "json" };

/**
 * Mensagem sem atendente (fluxo/robô da Poli e a resposta do lead a ele): entra no HubSpot quando o contato
 * tem Lead aberto no pipeline SDR (decisão do Felipe, 2026-12-16). Sem dono e sem alerta.
 */

process.env.HUBSPOT_FIELDS_ENABLED = "false";

vi.mock("../src/hubspot/contacts.js", () => ({ findContact: vi.fn() }));
vi.mock("../src/hubspot/leads.js", async (orig) => ({ ...(await orig<object>()), hasOpenSdrLead: vi.fn() }));
vi.mock("../src/hubspot/communications.js", () => ({ createCommunication: vi.fn(async () => "comm-1") }));
vi.mock("../src/hubspot/deals.js", () => ({
  getOpenDealsForContact: vi.fn(async () => []),
  writeCycleToDeals: vi.fn(),
  fillMissingDealChatLinks: vi.fn(async () => []),
}));
vi.mock("../src/hubspot/owners.js", () => ({ getOwnerIdByEmail: vi.fn(async () => "owner-1") }));
vi.mock("../src/alerts/googleChat.js", () => ({ sendLeadNotInHubSpotAlert: vi.fn() }));
vi.mock("../src/supabase/client.js", () => ({ isSupabaseConfigured: () => false, supabaseFetch: vi.fn() }));

const { processMessage } = await import("../src/pipeline/processMessage.js");
const { parseMessageEvent } = await import("../src/poli/parser.js");
const { poliWebhookBodySchema } = await import("../src/poli/types.js");
const { findContact } = await import("../src/hubspot/contacts.js");
const { hasOpenSdrLead, isOpenSdrLead } = await import("../src/hubspot/leads.js");
const { createCommunication } = await import("../src/hubspot/communications.js");
const { getOwnerIdByEmail } = await import("../src/hubspot/owners.js");
const { sendLeadNotInHubSpotAlert } = await import("../src/alerts/googleChat.js");

function semAtendente() {
  return { ...parseMessageEvent(poliWebhookBodySchema.parse(sent)), attendantEmail: undefined };
}

describe("mensagem sem atendente", () => {
  beforeEach(() => vi.clearAllMocks());

  it("contato com Lead aberto no pipeline SDR: registra sem dono", async () => {
    vi.mocked(findContact).mockResolvedValue({ contactId: "123", matchedVia: "POLI_ID" } as never);
    vi.mocked(hasOpenSdrLead).mockResolvedValue(true);
    const result = await processMessage(semAtendente());
    expect(result).toMatchObject({ outcome: "logged", contactId: "123" });
    expect(hasOpenSdrLead).toHaveBeenCalledWith("123");
    expect(vi.mocked(createCommunication).mock.calls[0][0].ownerId).toBeUndefined();
    expect(getOwnerIdByEmail).not.toHaveBeenCalled();
  });

  it("contato sem Lead aberto: ignora", async () => {
    vi.mocked(findContact).mockResolvedValue({ contactId: "123", matchedVia: "POLI_ID" } as never);
    vi.mocked(hasOpenSdrLead).mockResolvedValue(false);
    expect(await processMessage(semAtendente())).toEqual({ outcome: "skipped_not_presales" });
    expect(createCommunication).not.toHaveBeenCalled();
  });

  it("contato fora do HubSpot: ignora e não alerta", async () => {
    vi.mocked(findContact).mockResolvedValue(null as never);
    expect(await processMessage(semAtendente())).toEqual({ outcome: "skipped_not_presales" });
    expect(sendLeadNotInHubSpotAlert).not.toHaveBeenCalled();
    expect(hasOpenSdrLead).not.toHaveBeenCalled();
  });

  it("atendente fora das listas (suporte, IA Poliana) continua ignorado", async () => {
    const msg = { ...semAtendente(), attendantEmail: "ia.poliana@poli.digital" };
    expect(await processMessage(msg)).toEqual({ outcome: "skipped_not_presales" });
    expect(findContact).not.toHaveBeenCalled();
  });
});

describe("isOpenSdrLead", () => {
  const P = "841793591";
  it("etapa aberta do pipeline SDR", () => {
    expect(isOpenSdrLead({ hs_pipeline: P, hs_pipeline_stage_category: "IN_PROGRESS" }, P)).toBe(true);
    expect(isOpenSdrLead({ hs_pipeline: P, hs_pipeline_stage_category: "NEW" }, P)).toBe(true);
  });
  it("Descartado, DSQ, Qualificado ou outro pipeline não contam", () => {
    expect(isOpenSdrLead({ hs_pipeline: P, hs_pipeline_stage_category: "UNQUALIFIED" }, P)).toBe(false);
    expect(isOpenSdrLead({ hs_pipeline: P, hs_pipeline_stage_category: "QUALIFIED" }, P)).toBe(false);
    expect(isOpenSdrLead({ hs_pipeline: "outro", hs_pipeline_stage_category: "IN_PROGRESS" }, P)).toBe(false);
  });
});
