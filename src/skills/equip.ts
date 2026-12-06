/**
 * Equip skill.
 *
 * Equips an item into the hand, off-hand or an armor slot (auto-detected from the
 * item name when no slot is given). Success is verified by reading the slot.
 */
import type { AgentResponse } from '../llm/response-schema.js';
import {
  runWithTimeoutAndAbort,
  type EquipSlot,
  type SkillContext,
  type SkillExecutor,
  type SkillResult,
  type SkillWorldAdapter,
} from './contracts.js';

const SLOTS: readonly EquipSlot[] = ['hand', 'off-hand', 'head', 'torso', 'legs', 'feet'];

// Detects the natural equipment slot of an item from its name.
export function detectEquipSlot(itemName: string): EquipSlot {
  if (/_helmet$|^carved_pumpkin$|_head$|_skull$/.test(itemName)) return 'head';
  if (/_chestplate$|^elytra$/.test(itemName)) return 'torso';
  if (/_leggings$/.test(itemName)) return 'legs';
  if (/_boots$/.test(itemName)) return 'feet';
  if (itemName === 'shield') return 'off-hand';
  return 'hand';
}

export class EquipSkill implements SkillExecutor {
  constructor(private readonly world: SkillWorldAdapter) {}

  async execute(response: AgentResponse, context: SkillContext): Promise<SkillResult> {
    if (response.action !== 'equip') {
      return { status: 'failed', message: 'Invalid skill call: expected equip.' };
    }
    if (!context.player_authorized) {
      return { status: 'failed', message: 'Cannot equip items for an unauthorized player.' };
    }
    const item = response.action_args['item'];
    const slot = response.action_args['slot'];
    if (typeof item !== 'string' || !/^[a-z0-9_]+$/.test(item)) {
      return { status: 'failed', message: 'Invalid item name.' };
    }
    if (item === 'air') {
      return { status: 'failed', message: 'Cannot equip air; use unequip to take items off.' };
    }
    if (item === 'armor' || item === 'all') {
      const outcome = await runWithTimeoutAndAbort(async (signal) => {
        const worn = await this.world.equipAllArmor(signal);
        if (worn.length === 0) {
          return { status: 'failed' as const, message: 'No armor in inventory to wear.' };
        }
        return { status: 'verified_success' as const, message: `Wearing ${worn.join(', ')}.` };
      }, context);
      return outcome.ok ? outcome.value : outcome.result;
    }
    if (!this.world.isKnownItem(item)) {
      return { status: 'failed', message: `Unknown item: ${item}.` };
    }
    if (slot !== undefined && !SLOTS.includes(slot as EquipSlot)) {
      return { status: 'failed', message: 'Invalid slot (hand, off-hand, head, torso, legs, feet).' };
    }
    const outcome = await runWithTimeoutAndAbort(async (signal) => {
      try {
        const used = await this.world.equipItem(item, (slot as EquipSlot | undefined) ?? detectEquipSlot(item), signal);
        return { status: 'verified_success' as const, message: `Equipped ${item} (${used}).` };
      } finally {
        await this.stop();
      }
    }, context);
    return outcome.ok ? outcome.value : outcome.result;
  }

  async stop(): Promise<void> {
    for (const cleanup of [() => this.world.clearPathfinderGoal(), () => this.world.clearControlStates()]) {
      try {
        cleanup();
      } catch {
        // Cleanup errors are swallowed.
      }
    }
  }
}
