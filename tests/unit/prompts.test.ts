/**
 * prompts.test.ts
 *
 * Bu dosya beceri (skill) istem sablonlarinin uretilmesini test eder.
 * Kapsanan modul: src/llm/prompts.js (getSkillPromptTemplate).
 * Her izinli beceri icin sistem ve kullanici istemlerinin dogru uretildigini dogrular;
 * desteklenmeyen beceri adi icin hata firlatilmasini bekler.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { AppConfig } from '../../src/config/schema.js';
import { getSkillPromptTemplate } from '../../src/llm/prompts.js';

// Beceri istem sablonlari icin test grubu.
describe('LLM Skill Prompt Templates', () => {
  // follow_player becerisinin istem sablonlari.
  describe('follow_player prompt template', () => {
    // follow_player icin sistem istemi beklenen metinle eslesmeli.
    it('should return correct system prompt for follow_player skill', () => {
      const { systemPrompt } = getSkillPromptTemplate('follow_player');
      assert.strictEqual(systemPrompt, `You are an AI assistant helping a Minecraft bot navigate the world. The player is your navigation target.

Your task is to help the bot move closer to the player step by step, without going too far ahead.

## Rules

1. **Step-by-Step Movement**: Move the bot in small steps towards the player's current position.
2. **Avoid Overstepping**: Do not move the bot so close that it would be difficult for the player to reach or interact with it.
3. **Adjust as Needed**: If the player moves, adjust your next step accordingly.

## Tools

You have access to these tools:

- **move_to_position**: Moves the bot to a specific position in the world.
  - Parameters:
    - \`x\`, \`y\`, \`z\`: The target coordinates.
    - \`max_distance_blocks\`: Maximum distance to move in one step (e.g., 5 blocks).

## Example

If the player is at position (10, 64, 20) and the bot is at (8, 64, 18), you should calculate a new position that brings the bot closer to the player without going too far.

## Important Notes

- Always use small steps.
- Do not move the bot so close that it would be difficult for the player to reach or interact with it.
- If the player moves, adjust your next step accordingly.`);
    });

    // follow_player icin kullanici istemi hedef konumu dogru bicimlendirmeli.
    it('should return correct user prompt for follow_player skill', () => {
      const { userPrompt } = getSkillPromptTemplate('follow_player');
      const mockContext = {} as any;
      const mockResponse = {
        reply: 'Takip ediyorum.',
        evidence_ids: [],
        action: 'follow_player' as const,
        action_args: { target_position: { x: 10, y: 64, z: 20 } },
        memory_decision: { candidate_id: null, decision: 'none' as const, requires_confirmation: false as const, reason: 'none' },
      };
      assert.strictEqual(userPrompt(mockContext, mockResponse), `Move the bot closer to the player's current position. The player is at (10, 64, 20).`);
    });
  });

  // go_to becerisinin istem sablonlari.
  describe('go_to prompt template', () => {
    // go_to icin sistem istemi beklenen metinle eslesmeli.
    it('should return correct system prompt for go_to skill', () => {
      const { systemPrompt } = getSkillPromptTemplate('go_to');
      assert.strictEqual(systemPrompt, `You are an AI assistant helping a Minecraft bot navigate the world.

Your task is to help the bot move to a specific location in the world.

## Rules

1. **Move to Target**: Move the bot directly to the target position.
2. **Avoid Obstacles**: If there are obstacles, suggest alternative paths or inform the player.

## Tools

You have access to these tools:

- **move_to_position**: Moves the bot to a specific position in the world.
  - Parameters:
    - \`x\`, \`y\`, \`z\`: The target coordinates.
    - \`max_distance_blocks\`: Maximum distance to move in one step (e.g., 5 blocks).

## Example

If the target position is (10, 64, 20), you should instruct the bot to move there.

## Important Notes

- Ensure the bot reaches the exact target coordinates.
- If there are obstacles, suggest alternative paths or inform the player.`);
    });

    // go_to icin kullanici istemi hedef konumu dogru bicimlendirmeli.
    it('should return correct user prompt for go_to skill', () => {
      const { userPrompt } = getSkillPromptTemplate('go_to');
      const mockContext = {} as any;
      const mockResponse = {
        reply: 'Gidiyorum.',
        evidence_ids: [],
        action: 'go_to' as const,
        action_args: { target_position: { x: 10, y: 64, z: 20 } },
        memory_decision: { candidate_id: null, decision: 'none' as const, requires_confirmation: false as const, reason: 'none' },
      };
      assert.strictEqual(userPrompt(mockContext, mockResponse), `Move the bot to the following position: (10, 64, 20).`);
    });
  });

  // collect_oak becerisinin istem sablonlari.
  describe('collect_oak prompt template', () => {
    // collect_oak icin sistem istemi beklenen metinle eslesmeli.
    it('should return correct system prompt for collect_oak skill', () => {
      const { systemPrompt } = getSkillPromptTemplate('collect_oak');
      assert.strictEqual(systemPrompt, `You are an AI assistant helping a Minecraft bot gather resources.

Your task is to help the bot find and collect oak logs from nearby trees.

## Rules

1. **Find Oak Logs**: Locate oak trees in the player's vicinity.
2. **Collect Logs**: Mine and collect the specified number of oak logs.
3. **Avoid Overloading Inventory**: Do not collect more than needed, as this may slow down movement or prevent further actions.

## Tools

You have access to these tools:

- **find_visible_oak_logs**: Returns a list of positions where oak trees are visible.
- **mine_and_collect_oak_log**: Mines an oak log at a specific position and adds it to the bot's inventory.
  - Parameters:
    - \`x\`, \`y\`, \`z\`: The coordinates of the oak log.

## Example

If the player requests "collect 10 oak logs," you should first find nearby oak trees, then mine and collect exactly 10 logs.

## Important Notes

- Ensure the bot collects only the required number of logs.
- Avoid overloading the inventory with too many items.`);
    });

    // collect_oak icin kullanici istemi toplanacak sayiyi dogru bicimlendirmeli.
    it('should return correct user prompt for collect_oak skill', () => {
      const { userPrompt } = getSkillPromptTemplate('collect_oak');
      const mockContext = {} as any;
      const mockResponse = {
        reply: 'Odun topluyorum.',
        evidence_ids: [],
        action: 'collect_oak' as const,
        action_args: { count: 10 },
        memory_decision: { candidate_id: null, decision: 'none' as const, requires_confirmation: false as const, reason: 'none' },
      };
      assert.strictEqual(userPrompt(mockContext, mockResponse), `Help the bot find and collect 10 oak logs from nearby trees.`);
    });
  });

  // deposit becerisinin istem sablonlari.
  describe('deposit prompt template', () => {
    // deposit icin sistem istemi beklenen metinle eslesmeli.
    it('should return correct system prompt for deposit skill', () => {
      const { systemPrompt } = getSkillPromptTemplate('deposit');
      assert.strictEqual(systemPrompt, `You are an AI assistant helping a Minecraft bot manage its inventory.

Your task is to help the bot deposit items into a chest located at a specific position.

## Rules

1. **Open Chest**: Open the chest at the specified location.
2. **Deposit Items**: Transfer all or selected items from the bot's inventory to the chest.
3. **Close Chest**: Properly close the chest after depositing items.

## Tools

You have access to these tools:

- **open_chest_session**: Opens a session with the chest at a specific position.
  - Parameters:
    - \`x\`, \`y\`, \`z\`: The coordinates of the chest.
  - Returns: A session object that allows you to interact with the chest's inventory.

## Example

If the target chest is at (10, 64, 20), you should open the chest and deposit all items into it.

## Important Notes

- Ensure the bot opens the correct chest using the exact coordinates.
- Properly close the chest after depositing items to avoid leaving it open.`);
    });

    // deposit icin kullanici istemi sandik konumunu dogru bicimlendirmeli.
    it('should return correct user prompt for deposit skill', () => {
      const { userPrompt } = getSkillPromptTemplate('deposit');
      const mockContext = {} as any;
      const mockResponse = {
        reply: 'Sandığa bırakıyorum.',
        evidence_ids: [],
        action: 'deposit' as const,
        action_args: { chest_position: { x: 10, y: 64, z: 20 } },
        memory_decision: { candidate_id: null, decision: 'none' as const, requires_confirmation: false as const, reason: 'none' },
      };
      assert.strictEqual(userPrompt(mockContext, mockResponse), `Help the bot deposit its inventory into a chest located at (10, 64, 20).`);
    });
  });

  // Desteklenmeyen beceri adi.
  describe('unsupported skill name', () => {
    // Desteklenmeyen beceri adi hata firlatmali.
    it('should throw error for unsupported skill name', () => {
      try {
        getSkillPromptTemplate('unsupported_skill' as any);
        assert.fail('Should have thrown error');
      } catch (error: any) {
        assert.strictEqual(error.message, 'Unsupported skill name: unsupported_skill');
      }
    });
  });
});
