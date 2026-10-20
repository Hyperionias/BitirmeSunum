/**
 * executor.ts - Yoldas beceri yurutucusu (CompanionSkillExecutor).
 *
 * Bu modul izinli bes becerinin (stop, follow_player, go_to, collect_oak,
 * deposit) tek merkezden calistirilmasini, gorev yasam dongusunu, eszamanli
 * calisan gorevlerin guvenli sekilde iptal edilmesini ve sure asimlarini yonetir.
 * Modelden gelen yanit sema disi ise reddeder.
 *
 * Girdi: AgentResponse, SkillContext.
 * Cikti: SkillResult (verified_success, failed, cancelled veya timed_out).
 * Rol: Ajan (LLM) kararlari ile Minecraft dunya eylemleri arasindaki koprudur.
 */

import { agentResponseSchema, type AgentResponse } from '../llm/response-schema.js';
import { CollectOakSkill } from './collect-oak.js';
import type {
  SkillContext,
  SkillExecutor,
  SkillName,
  SkillResult,
  SkillWorldAdapter,
} from './contracts.js';
import { DepositSkill } from './deposit.js';
import { FollowPlayerSkill } from './follow-player.js';
import { GoToSkill } from './go-to.js';
import { StopSkill } from './stop.js';

// Izinli becerileri kaydeden ve calisma zamaninda yoneten ana yurutucu.
export class CompanionSkillExecutor implements SkillExecutor {
  // Kayitli tum izinli becerilerin haritasi.
  private readonly skills: ReadonlyMap<SkillName, SkillExecutor>;
  // Ozel durdurma becerisi referansi.
  private readonly stopSkill: StopSkill;
  // Halen yurutulmekte olan aktif beceri.
  private activeSkill: SkillExecutor | undefined;
  // Aktif gorevin iptal kontrolcusu.
  private activeTaskController: AbortController | undefined;

  constructor(world: SkillWorldAdapter, customSkills?: Partial<Record<SkillName, SkillExecutor>>) {
    // Acil durdurma tetiklendiginde aktif gorevi iptal edecek StopSkill ornegi.
    this.stopSkill = new StopSkill(world, () => {
      this.cancelActiveTaskController('Durdurma komutu (stop) ile iptal edildi.');
    });

    // Izinli bes temel beceriyi kayit haritasina ekle.
    const registry = new Map<SkillName, SkillExecutor>([
      ['stop', customSkills?.stop ?? this.stopSkill],
      ['follow_player', customSkills?.follow_player ?? new FollowPlayerSkill(world)],
      ['go_to', customSkills?.go_to ?? new GoToSkill(world)],
      ['collect_oak', customSkills?.collect_oak ?? new CollectOakSkill(world)],
      ['deposit', customSkills?.deposit ?? new DepositSkill(world)],
    ]);

    this.skills = registry;
  }

  // Model yanitini dogrular ve ilgili beceriyi guvenli sekilde calistirir.
  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    // Model ciktisinin Zod semasina uygunlugunu denetle.
    const parsed = agentResponseSchema.safeParse(response);
    if (!parsed.success) {
      return {
        status: 'failed',
        message: 'Şema dışı model çıktısı reddedildi.',
      };
    }

    const validResponse = parsed.data;
    // Hicbir eylem istenmediyse dogrudan basarili don.
    if (validResponse.action === 'none') {
      return {
        status: 'verified_success',
        message: 'Yürütülecek beceri yok (none).',
      };
    }

    // stop eylemi en yuksek oncelige sahiptir; onceki gorevi temizleyip durdur.
    if (validResponse.action === 'stop') {
      const stopHandler = this.skills.get('stop') ?? this.stopSkill;
      await this.stop();
      return stopHandler.execute(validResponse, context);
    }

    // Istenen eylemin kayitli izinli beceriler arasinda olup olmadigini kontrol et.
    const skill = this.skills.get(validResponse.action);
    if (!skill) {
      return {
        status: 'failed',
        message: `İzinli olmayan beceri reddedildi: ${String(validResponse.action)}`,
      };
    }

    // Onceki bir beceri halen calisiyorsa guvenli sekilde iptal et ve temizle.
    if (this.activeSkill !== undefined || this.activeTaskController !== undefined) {
      this.cancelActiveTaskController('Yeni beceri çağrısı nedeniyle önceki görev iptal edildi.');
      try {
        await this.activeSkill?.stop();
      } catch {
        // Onceki gorevin temizlik hatasi yutulur.
      }
    }

    // Yeni gorev icin ozel bir AbortController olustur.
    const taskController = new AbortController();
    this.activeTaskController = taskController;
    this.activeSkill = skill;

    // Dis baglam iptal edildiginde gorev kontrolcusunu de iptal et.
    const onContextAbort = () => {
      taskController.abort(context.signal.reason ?? 'Cancelled');
    };

    if (context.signal.aborted) {
      taskController.abort(context.signal.reason ?? 'Cancelled');
    } else {
      context.signal.addEventListener('abort', onContextAbort, { once: true });
    }

    // Birlesik gorev baglamini hazirla.
    const combinedContext: SkillContext = {
      signal: taskController.signal,
      timeout_ms: context.timeout_ms,
      player_authorized: context.player_authorized,
      player_navigation_requested: context.player_navigation_requested,
      max_replans: context.max_replans,
    };

    // Beceriyi calistir ve bitiste aktif referanslari temizle.
    try {
      return await skill.execute(validResponse, combinedContext);
    } finally {
      context.signal.removeEventListener('abort', onContextAbort);
      if (this.activeTaskController === taskController) {
        this.activeTaskController = undefined;
      }
      if (this.activeSkill === skill) {
        this.activeSkill = undefined;
      }
    }
  }

  // Tum aktif becerileri ve durdurma becerisini temizler.
  async stop(): Promise<void> {
    this.cancelActiveTaskController('Durdurma çağrısı ile görev iptal edildi.');
    const running = this.activeSkill;
    this.activeSkill = undefined;
    if (running !== undefined && running !== this.stopSkill) {
      try {
        await running.stop();
      } catch {
        // Temizlik hatasi yutulur.
      }
    }
    await this.stopSkill.stop();
  }

  // Aktif gorev kontrolcusune iptal sinyali gonderir.
  private cancelActiveTaskController(reason: string): void {
    if (this.activeTaskController !== undefined) {
      const controller = this.activeTaskController;
      this.activeTaskController = undefined;
      controller.abort(reason);
    }
  }
}
