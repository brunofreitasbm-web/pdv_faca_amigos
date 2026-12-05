# Campanha "prioridade na clínica" (WhatsApp)

Convida famílias do Playground/Circuito a agendar a avaliação inicial particular na clínica.

- **Público:**
  - Aceite de marketing, sem PARAR, criança de 1 a 12 anos.
  - Cerca de 1.364 famílias em 05/12/2026.
- **Templates:** `fa_clinica_prioridade_a` (exclusividade) e `fa_clinica_prioridade_b` (prova social).
  - Categoria MARKETING.
  - O botão abre o WhatsApp da Alessandra, (91) 98253-5176, com "(A)" ou "(B)" no texto.
- **Regras:**
  - Uma mensagem por família.
  - Teto de marketing de 45 dias.
  - Envio das 10h às 20h, horário de Belém.
  - Freio automático: mais de 3% de PARAR ou mais de 20% de falhas em 48h.

## Passo a passo (cada passo com ok do Bruno)

1. **Aplicar** a migration `20261205140000_fa_crm_clinica_particular.sql` e publicar a função `crm-clinica-particular-dispatch`.
2. **Submeter à Meta:** chamar `crm-templates-bootstrap` com
   `{"names":["fa_clinica_prioridade_a","fa_clinica_prioridade_b"]}`.
   Rodar de novo depois de 1 a 2 dias, para ativar o que a Meta aprovou.
3. **Envio de teste** para o próprio número, que recebe as duas versões:
   `{"to":"+5591XXXXXXXXX"}`.
4. **Conferir** quantas famílias receberiam: `{"dry_run":true}`.
5. **Lote de teste:** `{"max":50}`. Alterna A e B, 25 de cada.
6. **Medir em 48h:**
   - entregas, falhas e PARAR (consulta abaixo);
   - agendamentos que chegaram à Alessandra com (A) ou (B).
7. **Lotes seguintes:** `{"max":150,"variante":"A"}`, ou `"B"` se a B tiver vencido. Uma vez por dia.

Todas as chamadas usam `Authorization: Bearer <service role>`.

```sql
select e.variante, count(*) enviados,
  count(*) filter (where m.status in ('delivered','read')) entregues,
  count(*) filter (where m.status in ('failed','undelivered')) falhas,
  count(*) filter (where c.opt_in = false and c.opt_out_reason = 'USER_STOP') parar
from fa_crm_clinica_particular_envios e
left join fa_crm_messages m on m.twilio_sid = e.twilio_sid
left join fa_crm_contacts c on c.id = e.contact_id
group by 1;
```

## Roteiro curto para a Alessandra

1. **Acolher:** "Oi, [nome]! Que bom falar com você. Aqui é a Alessandra, da clínica FaçaAmigos 💛"
2. **Confirmar a prioridade:** "Como vocês já são família do Playground, consigo encaixar a avaliação com prioridade."
3. **Escutar:** "Me conta um pouco do [criança]: o que te fez pensar em procurar a gente?"
   Não dar diagnóstico nem prometer resultado.
4. **Valores:** só quando a família perguntar. Enviar a imagem dos planos particulares e lembrar que a avaliação conta como 1ª sessão.
5. **Agendar:** oferecer dois horários.
6. **Registrar a origem:** (A), (B), (Cartaz A) ou (Cartaz B).

**Antes de enviar:** confirmar que já há famílias do Playground em atendimento (é o que diz a prova social) e que a prioridade na agenda existe de verdade.
