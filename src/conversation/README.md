# Conversation, Memory Candidate and Confirmation Module

This module manages the player-bot conversation window, memory candidate extraction and the authorized player's approve/reject flow.

## Files

- `recent-messages.ts`: Sliding window holding the last six (or configured number of) messages; produces conversation events and formats them for M0/M1/M2 prompts.
- `candidate-extractor.ts`: Extracts memory candidates and the feature vector (`explicit_memory_request`, `player_named_location`, `contains_resource`, `contains_chest`, etc.) from the conversation. Explicit "remember this" phrases require direct approval.
- `confirmation.ts`: Manages candidates awaiting confirmation via the `ConfirmationManager` class. Only processes the authorized player's replies; prepares approved candidates for persistence and prevents rejected or unconfirmed candidates from reaching `go_to` or persistent locations.
- `index.ts`: Module exports.
