import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface ManagedProcessSpec {
  name: string;
  command: string;
  args: readonly string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  optional?: boolean;
  autoRestart?: boolean;
  maxRestarts?: number;
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void;
}

export type ManagedProcessState = 'stopped' | 'running' | 'missing' | 'failed';

export interface ManagedProcessStatus {
  name: string;
  state: ManagedProcessState;
  pid: number | null;
  restarts: number;
  lastError?: string;
}

interface ManagedEntry {
  spec: ManagedProcessSpec;
  child: ChildProcess | null;
  state: ManagedProcessState;
  restarts: number;
  lastError?: string;
  restartTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Bounded process supervisor for LodyNest embedded engines
 * (`convex-local-backend`, `riverrun-sqlite`, optional `derper` / `iroh-relay`).
 */
export class ManagedProcessSupervisor {
  private readonly entries = new Map<string, ManagedEntry>();
  private stopping = false;

  register(spec: ManagedProcessSpec): void {
    this.entries.set(spec.name, {
      spec,
      child: null,
      state: 'stopped',
      restarts: 0,
      restartTimer: null,
    });
  }

  startAll(): void {
    this.stopping = false;
    for (const entry of this.entries.values()) {
      if (entry.child && !entry.child.killed && entry.state === 'running') {
        continue;
      }
      this.startEntry(entry);
    }
  }

  private startEntry(entry: ManagedEntry): void {
    if (this.stopping) return;
    if (path.isAbsolute(entry.spec.command) && !fs.existsSync(entry.spec.command)) {
      entry.state = 'missing';
      entry.lastError = `Binary not found at ${entry.spec.command}`;
      return;
    }

    const child = spawn(entry.spec.command, [...entry.spec.args], {
      cwd: entry.spec.cwd,
      env: { ...process.env, ...entry.spec.env },
      stdio: 'pipe',
    });

    entry.child = child;
    entry.state = 'running';

    // Always drain piped stdio so long-lived daemons (Convex / Cloud Agent CLI)
    // never stall on a full 64 KiB OS pipe buffer.
    child.stdout?.on('data', (chunk: Buffer) => {
      entry.spec.onOutput?.('stdout', chunk.toString('utf8'));
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      entry.spec.onOutput?.('stderr', text);
      const trimmed = text.trim();
      if (trimmed) {
        entry.lastError = trimmed.slice(-500);
      }
    });

    child.once('error', (err) => {
      entry.child = null;
      entry.state = 'failed';
      entry.lastError = err.message;
    });

    child.once('exit', (code, signal) => {
      entry.child = null;
      if (this.stopping) {
        entry.state = 'stopped';
        return;
      }
      entry.state = 'failed';
      entry.lastError = `Exited with code=${code} signal=${signal}`;
      if (entry.spec.autoRestart === false) {
        return;
      }
      if (entry.spec.maxRestarts !== undefined && entry.restarts >= entry.spec.maxRestarts) {
        return;
      }
      entry.restarts += 1;
      const delayMs = Math.min(30_000, 1_000 * 2 ** Math.min(entry.restarts - 1, 5));
      entry.restartTimer = setTimeout(() => {
        entry.restartTimer = null;
        this.startEntry(entry);
      }, delayMs);
    });
  }

  statuses(): ManagedProcessStatus[] {
    return [...this.entries.values()].map((entry) => ({
      name: entry.spec.name,
      state: entry.state,
      pid: entry.child?.pid ?? null,
      restarts: entry.restarts,
      ...(entry.lastError ? { lastError: entry.lastError } : {}),
    }));
  }

  async stopAll(graceMs = 5_000): Promise<void> {
    this.stopping = true;
    const waits: Promise<void>[] = [];
    for (const entry of this.entries.values()) {
      if (entry.restartTimer) {
        clearTimeout(entry.restartTimer);
        entry.restartTimer = null;
      }
      const child = entry.child;
      if (!child || child.killed) {
        entry.state = 'stopped';
        continue;
      }
      waits.push(
        new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(killTimer);
            entry.child = null;
            entry.state = 'stopped';
            resolve();
          };
          const killTimer = setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {}
            finish();
          }, graceMs);
          child.once('exit', finish);
          try {
            child.kill('SIGTERM');
          } catch {
            finish();
          }
        })
      );
    }
    await Promise.all(waits);
  }
}
