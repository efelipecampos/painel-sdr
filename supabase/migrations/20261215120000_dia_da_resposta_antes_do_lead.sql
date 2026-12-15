-- Dia da resposta: lead que escreve antes de o Lead existir no HubSpot (decisão do Felipe, 2026-12-15).
-- Caso típico: o lead chama primeiro no WhatsApp e a SDR cria o Lead depois, quase sempre à mão ("Fontes off-line").
-- Antes ficava sem dia (a resposta caía antes da criação e de qualquer etapa); agora conta como "Respondeu D1".
-- Continua valendo só para resposta até 1 dia antes da criação do Lead e depois do Lead anterior do mesmo contato.
-- Resposta dada já em Qualificado, Garantir, DSQ ou Descartado segue sem marcar (decisão de 26/10, mantida em 15/12).

create or replace function painel.leads_para_marcar_dia(p_limit integer default 100)
returns table (hubspot_lead_id text, dia text, respondeu_em timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  with pend as materialized (
    select h.hubspot_lead_id, h.hubspot_contact_id, h.created_at, h.etapas_entrada,
           (select max(h2.created_at) from painel.hubspot_leads h2
             where h2.hubspot_contact_id = h.hubspot_contact_id and h2.created_at < h.created_at) as anterior
    from painel.hubspot_leads h
    where h.hubspot_contact_id is not null
      and h.created_at >= now() - interval '45 days'
      and h.respondeu_dia_marcado_at is null
      and h.etapas_entrada is not null
  ),
  msg as materialized (
    select l.hubspot_contact_id, m.sent_at
    from painel.chat_messages m
    join painel.leads l on l.id = m.lead_id
    where m.sender = 'lead' and not m.auto_reply
      and l.hubspot_contact_id in (select pend.hubspot_contact_id from pend)
  ),
  resp as (
    select p.hubspot_lead_id, p.created_at, p.etapas_entrada, min(m.sent_at) as em
    from pend p
    join msg m on m.hubspot_contact_id = p.hubspot_contact_id
              and m.sent_at >= p.created_at - interval '1 day'
              and m.sent_at > coalesce(p.anterior, '-infinity'::timestamptz)
    group by p.hubspot_lead_id, p.created_at, p.etapas_entrada
  )
  select r.hubspot_lead_id,
         case when u.etapa is not null then (select s.value ->> u.etapa from painel.settings s where s.key = 'hubspot_cadencia_etapas')
              else 'Respondeu D1'   -- ainda em Entrada, ou respondeu antes de o Lead ser criado
         end as dia,
         r.em
  from resp r
  left join lateral (
    select e.key as etapa from jsonb_each_text(r.etapas_entrada) e
     where painel.data_hubspot(e.value) <= r.em
     order by painel.data_hubspot(e.value) desc limit 1
  ) u on true
  where r.em < now() - interval '30 minutes'
  order by r.em
  limit greatest(coalesce(p_limit, 100), 1);
$$;
revoke execute on function painel.leads_para_marcar_dia(integer) from public, anon, authenticated;
grant execute on function painel.leads_para_marcar_dia(integer) to service_role;

-- Reprocessa os Leads dos últimos 45 dias que ficaram sem dia, para os que responderam antes de existir ganharem D1.
-- Os demais (resposta fora da cadência) voltam com o mesmo resultado de antes e são registrados de novo sem dia.
update painel.hubspot_leads
   set respondeu_dia_marcado_at = null
 where respondeu_dia is null
   and respondeu_dia_marcado_at is not null
   and created_at >= now() - interval '45 days';
