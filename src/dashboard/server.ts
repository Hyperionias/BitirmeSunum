/**
 * server.ts - Live monitoring dashboard (SSE) for Thesis Defense.
 *
 * Publishes live LLM telemetry plus 4 real-time scientific panels:
 * 1. Interactive Knowledge Graph (SVG) with M1 Seed & M2 2-Hop highlights
 * 2. M0 vs M1 vs M2 Shadow Retrieval Comparison (700-token budget bars)
 * 3. 2D Line-of-Sight (LoS) Radar (visible vs wall-occluded hidden blocks)
 * 4. F0/F1 Contextual Bandit Policy Decision & Q-value scores
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export interface LlmLogEntry {
  id: string;
  timestamp: string;
  playerMessage: string;
  systemPrompt: string;
  chatHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
  rawOutput: string;
  cleanReply: string;
  latencyMs: number;
  model: string;
  status: 'success' | 'error';
  errorDetails?: string;
}

export interface BotDashboardState {
  botName: string;
  playerName: string;
  chatModel: string;
  memoryMode: string;
  policyMode?: string;
  botMode?: string;
  entityCount?: number;
  relationCount?: number;
  botStatus: 'connecting' | 'online' | 'offline';
  botPosition?: { x: number; y: number; z: number } | null;
  botHealth?: number;
  botFood?: number;
  lastAction?: string;
}

export interface DashboardGraphSnapshot {
  entities: Array<{
    entity_id: string;
    type: string;
    name: string;
    position: { x: number; y: number; z: number } | null;
    status?: string;
  }>;
  relations: Array<{
    relation_id: string;
    from_entity_id: string;
    to_entity_id: string;
    type: string;
  }>;
  highlightedSeedIds: string[];
  highlightedGraphIds: string[];
  highlightedRelationIds: string[];
}

export interface DashboardRetrievalComparison {
  query: string;
  activeMode: string;
  budgetTokens: number;
  m0: { tokens: number; preview: string };
  m1: { tokens: number; entityCount: number; preview: string };
  m2: { tokens: number; entityCount: number; relationCount: number; preview: string };
}

export interface DashboardLosRadar {
  botPos: { x: number; y: number; z: number };
  maxDistance: number;
  visibleBlocks: Array<{ name: string; x: number; y: number; z: number }>;
  hiddenBlocks: Array<{ name: string; x: number; y: number; z: number }>;
}

export interface DashboardBanditEntry {
  id: string;
  timestamp: string;
  candidateSummary: string;
  candidateType: string;
  algorithm: string;
  action: string;
  qAsk: number;
  qSkip: number;
  features: Record<string, unknown>;
  cumulativeReward: number;
}

class DashboardServer {
  private clients: Set<ServerResponse> = new Set();
  private logs: LlmLogEntry[] = [];
  private state: BotDashboardState = {
    botName: '-',
    playerName: '-',
    chatModel: 'gemini-3.5-flash-lite',
    memoryMode: 'M2',
    policyMode: 'F1',
    botMode: 'companion',
    entityCount: 0,
    relationCount: 0,
    botStatus: 'offline',
    botPosition: null,
    lastAction: 'Waiting for live bot connection (npm run live:dashboard).',
  };
  private graphSnapshot: DashboardGraphSnapshot = {
    entities: [],
    relations: [],
    highlightedSeedIds: [],
    highlightedGraphIds: [],
    highlightedRelationIds: [],
  };
  private retrievalComparison: DashboardRetrievalComparison | null = null;
  private losRadar: DashboardLosRadar | null = null;
  private banditDecisions: DashboardBanditEntry[] = [];

  private server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host || 'localhost'}`);

    // SSE endpoint: live event stream
    if (url.pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write('\n');

      const initPayload = JSON.stringify({
        type: 'init',
        data: {
          state: this.state,
          logs: this.logs.slice(-30),
          graph: this.graphSnapshot,
          retrievalComparison: this.retrievalComparison,
          losRadar: this.losRadar,
          banditDecisions: this.banditDecisions.slice(-20),
        },
      });
      res.write(`data: ${initPayload}\n\n`);

      this.clients.add(res);

      req.on('close', () => {
        this.clients.delete(res);
      });
      return;
    }

    // REST endpoint: current status
    if (url.pathname === '/api/status' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(
        JSON.stringify({
          state: this.state,
          logs: this.logs,
          graph: this.graphSnapshot,
          retrievalComparison: this.retrievalComparison,
          losRadar: this.losRadar,
          banditDecisions: this.banditDecisions,
        }),
      );
      return;
    }

    if (url.pathname === '/api/graph' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify(this.graphSnapshot));
      return;
    }

    // Home page: HTML / web dashboard
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const htmlPath = join(import.meta.dirname, 'public', 'index.html');
      if (existsSync(htmlPath)) {
        const html = readFileSync(htmlPath, 'utf-8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  });

  public start(port = 3000): Promise<number> {
    return new Promise((resolve) => {
      this.server.listen(port, () => {
        console.log(`\n==================================================`);
        console.log(`🌐 LLM Visual Dashboard Active: http://localhost:${port}`);
        console.log(`==================================================\n`);
        resolve(port);
      });
      this.server.on('error', (err: any) => {
        if (err.code === 'EADDRINUSE') {
          console.warn(`! Port ${port} in use, trying ${port + 1}...`);
          this.server.listen(port + 1, () => {
            console.log(`🌐 LLM Visual Dashboard Active: http://localhost:${port + 1}`);
            resolve(port + 1);
          });
        }
      });
    });
  }

  public updateState(partial: Partial<BotDashboardState>) {
    this.state = { ...this.state, ...partial };
    this.broadcast({ type: 'state', data: this.state });
  }

  public updateGraph(snapshot: DashboardGraphSnapshot) {
    this.graphSnapshot = snapshot;
    this.state = {
      ...this.state,
      entityCount: snapshot.entities.length,
      relationCount: snapshot.relations.length,
    };
    this.broadcast({ type: 'graph', data: snapshot });
    this.broadcast({ type: 'state', data: this.state });
  }

  public updateRetrievalComparison(comp: DashboardRetrievalComparison) {
    this.retrievalComparison = comp;
    this.broadcast({ type: 'retrieval', data: comp });
  }

  public updateLosRadar(radar: DashboardLosRadar) {
    this.losRadar = radar;
    this.broadcast({ type: 'los_radar', data: radar });
  }

  public addBanditDecision(entry: Omit<DashboardBanditEntry, 'id' | 'timestamp'>) {
    const full: DashboardBanditEntry = {
      ...entry,
      id: 'bnd_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
      timestamp: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    };
    this.banditDecisions.push(full);
    if (this.banditDecisions.length > 50) {
      this.banditDecisions.shift();
    }
    this.broadcast({ type: 'bandit', data: full });
  }

  public addLog(entry: Omit<LlmLogEntry, 'id' | 'timestamp'>) {
    const fullEntry: LlmLogEntry = {
      ...entry,
      id: 'log_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
      timestamp: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    };
    this.logs.push(fullEntry);
    if (this.logs.length > 100) {
      this.logs.shift();
    }
    this.broadcast({ type: 'log', data: fullEntry });
  }

  private broadcast(payload: any) {
    const message = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      try {
        client.write(message);
      } catch {
        this.clients.delete(client);
      }
    }
  }
}

export const dashboard = new DashboardServer();

// When run directly, only an empty panel opens; no fake data is published.
// For real data: npm run live:dashboard
if (process.argv[1]?.endsWith('server.ts') || process.argv[1]?.endsWith('server.js')) {
  void dashboard.start(Number(process.env['DASHBOARD_PORT'] ?? 3000));
}
