/**
 * executor.ts - Companion skill executor (CompanionSkillExecutor).
 *
 * This module manages running the five allowed skills (stop, follow_player, go_to, collect_oak,
 * deposit) from a single place, the task lifecycle, safe cancellation of concurrently
 * running tasks and timeouts.
 * It rejects model responses that do not match the schema.
 *
 * Input: AgentResponse, SkillContext.
 * Output: SkillResult (verified_success, failed, cancelled or timed_out).
 * Role: the bridge between agent (LLM) decisions and Minecraft world actions.
 */

import { agentResponseSchema, type AgentResponse } from '../llm/response-schema.js';
import { CollectOakSkill } from './collect-oak.js';
import { CraftSkill } from './craft.js';
import { SmeltSkill } from './smelt.js';
import { MineBlockSkill } from './mine-block.js';
import { EatSkill } from './eat.js';
import { PlaceBlockSkill } from './place-block.js';
import { UnequipSkill } from './unequip.js';
import { ForgetMemorySkill } from './forget-memory.js';
import { ApproachSkill } from './approach.js';
import { LookAtSkill } from './look-at.js';
import { FindSkill } from './find.js';
import { ChestTransferSkill } from './chest-transfer.js';
import { AttackSkill } from './attack.js';
import { SleepSkill } from './sleep.js';
import { EquipSkill } from './equip.js';
import { GiveItemSkill } from './give-item.js';
import { UseBlockSkill } from './use-block.js';
import { FarmSkill } from './farm.js';
import { FishSkill } from './fish.js';
import { BuildSkill } from './build.js';
import { PickupItemsSkill } from './pickup-items.js';
import { SetBehaviorSkill } from './set-behavior.js';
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

// Main executor that registers allowed skills and manages them at runtime.
export class CompanionSkillExecutor implements SkillExecutor {
  // Map of all registered allowed skills.
  private readonly skills: ReadonlyMap<SkillName, SkillExecutor>;
  // Reference to the special stop skill.
  private readonly stopSkill: StopSkill;
  // The currently running active skill.
  private activeSkill: SkillExecutor | undefined;
  // Abort controller of the active task.
  private activeTaskController: AbortController | undefined;

  constructor(world: SkillWorldAdapter, customSkills?: Partial<Record<SkillName, SkillExecutor>>) {
    // StopSkill instance that cancels the active task when an emergency stop is triggered.
    this.stopSkill = new StopSkill(world, () => {
      this.cancelActiveTaskController('Cancelled by stop command.');
    });

    // Add the allowed core skills to the registry map.
    const registry = new Map<SkillName, SkillExecutor>([
      ['stop', customSkills?.stop ?? this.stopSkill],
      ['follow_player', customSkills?.follow_player ?? new FollowPlayerSkill(world)],
      ['go_to', customSkills?.go_to ?? new GoToSkill(world)],
      ['collect_oak', customSkills?.collect_oak ?? new CollectOakSkill(world)],
      ['craft', customSkills?.craft ?? new CraftSkill(world)],
      ['smelt', customSkills?.smelt ?? new SmeltSkill(world)],
      ['mine_block', customSkills?.mine_block ?? new MineBlockSkill(world)],
      ['eat', customSkills?.eat ?? new EatSkill(world)],
      ['place_block', customSkills?.place_block ?? new PlaceBlockSkill(world)],
      ['unequip', customSkills?.unequip ?? new UnequipSkill(world)],
      ['forget_memory', customSkills?.forget_memory ?? new ForgetMemorySkill()],
      ['approach', customSkills?.approach ?? new ApproachSkill(world)],
      ['look_at', customSkills?.look_at ?? new LookAtSkill(world)],
      ['find', customSkills?.find ?? new FindSkill(world)],
      ['chest_transfer', customSkills?.chest_transfer ?? new ChestTransferSkill(world)],
      ['attack', customSkills?.attack ?? new AttackSkill(world)],
      ['sleep', customSkills?.sleep ?? new SleepSkill(world)],
      ['equip', customSkills?.equip ?? new EquipSkill(world)],
      ['give_item', customSkills?.give_item ?? new GiveItemSkill(world)],
      ['use_block', customSkills?.use_block ?? new UseBlockSkill(world)],
      ['farm', customSkills?.farm ?? new FarmSkill(world)],
      ['fish', customSkills?.fish ?? new FishSkill(world)],
      ['build', customSkills?.build ?? new BuildSkill(world)],
      ['pickup_items', customSkills?.pickup_items ?? new PickupItemsSkill(world)],
      ['set_behavior', customSkills?.set_behavior ?? new SetBehaviorSkill(world)],
      ['deposit', customSkills?.deposit ?? new DepositSkill(world)],
    ]);

    this.skills = registry;
  }

  // Validates the model response and safely runs the corresponding skill.
  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    // Check that the model output conforms to the Zod schema.
    const parsed = agentResponseSchema.safeParse(response);
    if (!parsed.success) {
      return {
        status: 'failed',
        message: 'Rejected model output that does not match the schema.',
      };
    }

    const validResponse = parsed.data;
    // If no action was requested, return success directly.
    if (validResponse.action === 'none') {
      return {
        status: 'verified_success',
        message: 'No skill to execute (none).',
      };
    }

    // The stop action has the highest priority; clear the previous task and stop.
    if (validResponse.action === 'stop') {
      const stopHandler = this.skills.get('stop') ?? this.stopSkill;
      await this.stop();
      return stopHandler.execute(validResponse, context);
    }

    // Check whether the requested action is among the registered allowed skills.
    const skill = this.skills.get(validResponse.action);
    if (!skill) {
      return {
        status: 'failed',
        message: `Rejected disallowed skill: ${String(validResponse.action)}`,
      };
    }

    // If a previous skill is still running, safely cancel and clean it up.
    if (this.activeSkill !== undefined || this.activeTaskController !== undefined) {
      this.cancelActiveTaskController('Previous task cancelled due to a new skill call.');
      try {
        await this.activeSkill?.stop();
      } catch {
        // Cleanup errors of the previous task are swallowed.
      }
    }

    // Create a dedicated AbortController for the new task.
    const taskController = new AbortController();
    this.activeTaskController = taskController;
    this.activeSkill = skill;

    // When the outer context is cancelled, also abort the task controller.
    const onContextAbort = () => {
      taskController.abort(context.signal.reason ?? 'Cancelled');
    };

    if (context.signal.aborted) {
      taskController.abort(context.signal.reason ?? 'Cancelled');
    } else {
      context.signal.addEventListener('abort', onContextAbort, { once: true });
    }

    // Prepare the combined task context.
    const combinedContext: SkillContext = {
      signal: taskController.signal,
      timeout_ms: context.timeout_ms,
      player_authorized: context.player_authorized,
      player_navigation_requested: context.player_navigation_requested,
      max_replans: context.max_replans,
    };

    // Run the skill and clear active references when done.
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

  // Cleans up all active skills and the stop skill.
  async stop(): Promise<void> {
    this.cancelActiveTaskController('Task cancelled by stop call.');
    const running = this.activeSkill;
    this.activeSkill = undefined;
    if (running !== undefined && running !== this.stopSkill) {
      try {
        await running.stop();
      } catch {
        // Cleanup errors are swallowed.
      }
    }
    await this.stopSkill.stop();
  }

  // Sends an abort signal to the active task controller.
  private cancelActiveTaskController(reason: string): void {
    if (this.activeTaskController !== undefined) {
      const controller = this.activeTaskController;
      this.activeTaskController = undefined;
      controller.abort(reason);
    }
  }
}
