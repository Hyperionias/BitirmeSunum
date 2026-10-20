/**
 * Beceri istem (prompt) sablonlari.
 *
 * Bu modul, her izinli beceri icin sistem ve kullanici istemlerini hazirlar.
 * Girdi: beceri adi. Cikti: ilgili PromptTemplate (sistem ve kullanici istemi).
 * Projedeki rolu: dil modeline oyun icinde yapilmasi gereken adimi anlatan metinleri olusturur.
 */
import type { AppConfig } from '../config/schema.js';
import type { SkillContext, SkillName } from '../skills/contracts.js';
import type { AgentResponse } from './response-schema.js';

// Bir beceri icin sistem ve kullanici istemlerini tutan sablon.
export interface PromptTemplate {
  readonly systemPrompt: string;
  // Kullanici istemi, beceri baglamindan ve onceki yanittan turetilir.
  readonly userPrompt: (context: SkillContext, response: AgentResponse) => string;
}

// Beceri adina gore ilgili istem sablonunu dondurur; bilinmeyen ad hata firlatir.
export function getSkillPromptTemplate(skillName: SkillName): PromptTemplate {
  switch (skillName) {
    case 'follow_player':
      return followPlayerPromptTemplate;
    case 'go_to':
      return goToPromptTemplate;
    case 'collect_oak':
      return collectOakPromptTemplate;
    case 'deposit':
      return depositPromptTemplate;
    default:
      throw new Error(`Unsupported skill name: ${skillName}`);
  }
}

// Oyuncuyu takip becerisi icin istem sablonu.
const followPlayerPromptTemplate: PromptTemplate = {
  systemPrompt: `You are an AI assistant helping a Minecraft bot navigate the world. The player is your navigation target.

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
- If the player moves, adjust your next step accordingly.`,

  userPrompt: (_context, response) => {
    // Hedef konum yanitin action_args alanindan okunur; yoksa sifir kullanilir.
    const targetPosition = (response.action_args as any).target_position ?? { x: 0, y: 0, z: 0 };
    return `Move the bot closer to the player's current position. The player is at (${targetPosition.x}, ${targetPosition.y}, ${targetPosition.z}).`;
  },
};

// Belirli bir konuma gitme becerisi icin istem sablonu.
const goToPromptTemplate: PromptTemplate = {
  systemPrompt: `You are an AI assistant helping a Minecraft bot navigate the world.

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
- If there are obstacles, suggest alternative paths or inform the player.`,

  userPrompt: (_context, response) => {
    // Hedef konum yanitin action_args alanindan okunur; yoksa sifir kullanilir.
    const targetPosition = (response.action_args as any).target_position ?? { x: 0, y: 0, z: 0 };
    return `Move the bot to the following position: (${targetPosition.x}, ${targetPosition.y}, ${targetPosition.z}).`;
  },
};

// Mese agaci (oak) toplama becerisi icin istem sablonu.
const collectOakPromptTemplate: PromptTemplate = {
  systemPrompt: `You are an AI assistant helping a Minecraft bot gather resources.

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
- Avoid overloading the inventory with too many items.`,

  userPrompt: (_context, response) => {
    // Toplanacak agac sayisi yanittan okunur; yoksa 1 varsayilir.
    const count = (response.action_args as any).count ?? 1;
    return `Help the bot find and collect ${count} oak logs from nearby trees.`;
  },
};

// Esyalari sandiga birakma (deposit) becerisi icin istem sablonu.
const depositPromptTemplate: PromptTemplate = {
  systemPrompt: `You are an AI assistant helping a Minecraft bot manage its inventory.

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
- Properly close the chest after depositing items to avoid leaving it open.`,

  userPrompt: (_context, response) => {
    // Sandik konumu yanitin action_args alanindan okunur; yoksa sifir kullanilir.
    const targetPosition = (response.action_args as any).chest_position ?? { x: 0, y: 0, z: 0 };
    return `Help the bot deposit its inventory into a chest located at (${targetPosition.x}, ${targetPosition.y}, ${targetPosition.z}).`;
  },
};
