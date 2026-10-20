/**
 * Model yaniti Zod semasi.
 *
 * Bu modul, dil modelinin urettigi yanitin yapisini Zod ile tanimlar ve dogrular.
 * Girdi: JSON biciminde model yaniti. Cikti: dogrulanmis AgentResponse tipi veya hata.
 * Projedeki rolu: model ciktisinin izinli becerilere ve hafiza kararlarina uydugunu garanti eder.
 */
import { z } from 'zod';

// Şema sadece biçimi doğrular. Onay ve dayanakların gerçekliği orkestratörde ayrıca kontrol edilmeli.
// Olay kimligi evt_ on ekiyle baslamalidir.
const eventId = z.string().regex(/^evt_.+$/);
// Aday kimligi cand_ on ekiyle baslamalidir.
const candidateId = z.string().regex(/^cand_.+$/);
// Argumani olmayan beceriler icin bos nesne semasi.
const emptyArgs = z.strictObject({});
// Izinli becerileri ve her birinin arguman yapisini tek bir ayrimli birlik olarak tanimlar.
const actionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('none'), action_args: emptyArgs }),
  z.strictObject({ action: z.literal('stop'), action_args: emptyArgs }),
  z.strictObject({ action: z.literal('follow_player'), action_args: emptyArgs }),
  z.strictObject({ action: z.literal('go_to'), action_args: z.strictObject({
    target_entity_id: z.string().regex(/^ent_.+$/),
  }) }),
  z.strictObject({ action: z.literal('collect_oak'), action_args: z.strictObject({
    count: z.number().int().positive(),
  }) }),
  z.strictObject({ action: z.literal('deposit'), action_args: z.strictObject({
    chest_entity_id: z.string().regex(/^ent_.+$/),
  }) }),
]);

// Hafiza adayi hakkinda verilebilecek kararlari ve her kararin zorunlu alanlarini tanimlar.
const memoryDecision = z.discriminatedUnion('decision', [
  z.strictObject({ candidate_id: z.null(), decision: z.literal('none'),
    requires_confirmation: z.literal(false), reason: z.string() }),
  z.strictObject({ candidate_id: candidateId, decision: z.literal('ask_confirmation'),
    requires_confirmation: z.literal(true), reason: z.string() }),
  z.strictObject({ candidate_id: candidateId, decision: z.literal('skip_candidate'),
    requires_confirmation: z.literal(false), reason: z.string() }),
  z.strictObject({ candidate_id: candidateId, decision: z.literal('direct_approve'),
    requires_confirmation: z.literal(false), reason: z.string() }),
]);

// Model yanitinin tam semasi; ek olarak action ile action_args uyumu da denetlenir.
export const agentResponseSchema = z.strictObject({
  reply: z.string().min(1),
  evidence_ids: z.array(eventId),
  action: z.enum(['none', 'follow_player', 'go_to', 'collect_oak', 'deposit', 'stop']),
  action_args: z.record(z.string(), z.unknown()),
  memory_decision: memoryDecision,
}).superRefine((response, context) => {
  // Beceri ile argumanlarinin eslesmesi ayrica actionSchema ile dogrulanir.
  const result = actionSchema.safeParse({ action: response.action, action_args: response.action_args });
  if (!result.success) {
    context.addIssue({ code: 'custom', path: ['action_args'], message: 'Beceri argümanları şemaya uymuyor.' });
  }
});

// AgentResponse tipi semadan turetilir; dis kod bu tipi kullanir.
export type AgentResponse = z.infer<typeof agentResponseSchema>;
export type { PolicyAction } from '../domain/types.js';