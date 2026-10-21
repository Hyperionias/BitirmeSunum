/**
 * Beceri (skill) sozlesmeleri ve ortak yardimcilar.
 *
 * Bu modul becerilerin kullandigi ortak tipleri, dunya bagdastirici arayuzunu
 * ve sure/iptal yonetim yardimcilarini tanimlar.
 *
 * Girdi: cagiran becerilerden gelen yanit, baglam ve dunya erisimi.
 * Cikti: SkillResult, sure/iptal sonuclari ve yardimci donusleri.
 * Projedeki rolu: tum izinli becerilerin uzerine insa edildigi ortak
 * sozlesme katmanidir.
 */
import type { Entity, EntityId, Position } from '../domain/types.js';
import type { AgentResponse } from '../llm/response-schema.js';

// Modelin uretebilecegi ve izinli beceri kumesine ait eylem adlari.
export type SkillName = Exclude<AgentResponse['action'], 'none'>;

// Bir becerinin calismasi sonucunda donen durum ve mesaj.
export interface SkillResult {
  readonly status: 'verified_success' | 'failed' | 'cancelled' | 'timed_out';
  readonly message: string;
}

// Bir becerinin yurutulmesi icin gereken baglam: sinyal, sure, yetki.
export interface SkillContext {
  readonly signal: AbortSignal;
  readonly timeout_ms: number;
  // Gercek oyuncunun hedefe gitme istegi ve hedef kaydinin onayi yurutmeden once dogrulanacak.
  readonly player_authorized: boolean;
  readonly player_navigation_requested?: boolean | undefined;
  readonly max_replans?: number | undefined;
}

// Her becerinin uygulamasi gereken calistir/durdur arayuzu.
export interface SkillExecutor {
  execute(response: AgentResponse, context: SkillContext): Promise<SkillResult>;
  stop(): Promise<void>;
}

// Onayli varlik kimliginden varlik kaydina bakan yardimci tip.
export type ApprovedEntityLookup = (entityId: EntityId) => Entity | undefined;

// Acik bir sandikla calismayi kapsayan oturum arayuzu.
export interface ChestSession {
  getChestItemCount(itemName: string): number;
  depositItems(itemName: string, count: number, signal: AbortSignal): Promise<number>;
  close(): Promise<void>;
}

// Becerilerin oyun dunyasina erismek icin kullandigi tek arayuz.
export interface SkillWorldAdapter {
  getBotState(): {
    readonly world_id: string;
    readonly dimension: string;
    readonly position: Position;
  };
  getAuthorizedPlayerState(): {
    readonly username: string;
    readonly world_id: string;
    readonly dimension: string;
    readonly position: Position;
    readonly visible: boolean;
  } | null;
  resolveApprovedEntity(entityId: EntityId): Entity | undefined;
  moveToPosition(target: Position, maxDistanceBlocks: number, signal: AbortSignal): Promise<void>;
  followPlayerStep(target: Position, followDistanceBlocks: number, signal: AbortSignal): Promise<void>;
  findVisibleOakLogs(): readonly Position[];
  mineAndCollectOakLog(blockPosition: Position, signal: AbortSignal): Promise<void>;
  getInventoryItemCount(itemName: string): number;
  isInventoryFull(): boolean;
  openChestSession(chestPosition: Position, signal: AbortSignal): Promise<ChestSession>;
  clearPathfinderGoal(): void;
  clearControlStates(): void;
  stopDigging(): void;
  closeActiveContainer(): Promise<void>;
}

// Iki konum arasindaki uc boyutlu Oklid mesafesini hesaplar.
export function euclideanDistance3D(a: Position, b: Position): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// Iptal sinyalinin sebebine gore timed_out veya cancelled sonucunu uretir.
export function classifyAbortSignal(signal: AbortSignal, fallbackMessage: string): SkillResult {
  const reason = typeof signal.reason === 'string' ? signal.reason : '';
  // Iptal sebebi zaman asimina isaret ediyorsa timed_out uretir.
  if (
    reason.toLowerCase().includes('timeout') ||
    (signal.reason instanceof Error && signal.reason.name === 'TimeoutError')
  ) {
    return {
      status: 'timed_out',
      message: reason || 'Beceri süre sınırını aştı.',
    };
  }
  return {
    status: 'cancelled',
    message: reason || fallbackMessage,
  };
}

// Bir beceri islemini sure siniri ve iptal zinciri altinda calistirir.
export async function runWithTimeoutAndAbort<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  context: SkillContext,
): Promise<{ ok: true; value: T } | { ok: false; result: SkillResult }> {
  // Baslamadan once iptal edildiyse dogrudan sonuc don.
  if (context.signal.aborted) {
    return { ok: false, result: classifyAbortSignal(context.signal, 'Beceri başlamadan önce iptal edildi.') };
  }

  // Beceriye ozgu bir iptal denetleyicisi kurar ve ust sinyale baglar.
  const timeoutController = new AbortController();
  const onParentAbort = () => {
    timeoutController.abort(context.signal.reason ?? 'Cancelled');
  };
  context.signal.addEventListener('abort', onParentAbort, { once: true });

  // Sure doldugunda gorevi iptal eden zamanlayiciyi kurar.
  const timer = setTimeout(() => {
    timeoutController.abort('Skill timeout exceeded');
  }, context.timeout_ms);

  // Islemi calistirir; sure dolduysa veya iptal olduysa uygun sonucu doner.
  try {
    const value = await operation(timeoutController.signal);
    if (timeoutController.signal.aborted) {
      return {
        ok: false,
        result: classifyAbortSignal(timeoutController.signal, 'Beceri yürütme sırasında iptal edildi.'),
      };
    }
    return { ok: true, value };
  } catch (err) {
    if (timeoutController.signal.aborted) {
      return {
        ok: false,
        result: classifyAbortSignal(timeoutController.signal, 'Beceri yürütme sırasında iptal edildi.'),
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      result: { status: 'failed', message },
    };
  // Her durumda zamanlayiciyi temizler ve dinleyiciyi kaldirir.
  } finally {
    clearTimeout(timer);
    context.signal.removeEventListener('abort', onParentAbort);
  }
}
