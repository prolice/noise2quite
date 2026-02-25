import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

// ── Log entry model ────────────────────────────────────────────────────────────

export type LogLevel = 'info' | 'warn' | 'error' | 'tick';

export interface LogEntry {
  id:        number;
  level:     LogLevel;
  timeLabel: string;   // HH:mm:ss.mmm
  message:   string;
}

// Max entries kept in memory to avoid unbounded growth
const MAX_ENTRIES = 200;

// ─────────────────────────────────────────────────────────────────────────────

/**
 * DebugPanelService
 *
 * Central in-app debug logger.  Any service or component can inject this and
 * call log/warn/error to push timestamped entries into the observable stream
 * that the debug panel reads.
 *
 * Disabled by default – set enabled = true (or call toggle()) to start
 * collecting.  When disabled, log() calls are no-ops so there is zero overhead
 * in production paths.
 */
@Injectable({ providedIn: 'root' })
export class DebugPanelService {

  private _enabled = false;
  private _seq     = 0;

  readonly entries$ = new BehaviorSubject<LogEntry[]>([]);

  // ─── Control ────────────────────────────────────────────────────────────────

  get enabled(): boolean { return this._enabled; }

  enable():  void { this._enabled = true;  this.log('info', '── Debug panel enabled ──'); }
  disable(): void { this._enabled = false; }
  toggle():  void { this._enabled ? this.disable() : this.enable(); }
  clear():   void { this.entries$.next([]); }

  // ─── Logging API ────────────────────────────────────────────────────────────

  log(level: LogLevel, message: string): void {
    if (!this._enabled) return;

    const now    = new Date();
    const h      = now.getHours().toString().padStart(2, '0');
    const m      = now.getMinutes().toString().padStart(2, '0');
    const s      = now.getSeconds().toString().padStart(2, '0');
    const ms     = now.getMilliseconds().toString().padStart(3, '0');

    const entry: LogEntry = {
      id:        ++this._seq,
      level,
      timeLabel: `${h}:${m}:${s}.${ms}`,
      message,
    };

    const current = this.entries$.value;
    const next    = current.length >= MAX_ENTRIES
      ? [...current.slice(1), entry]   // rolling window
      : [...current, entry];

    this.entries$.next(next);
  }

  info  (msg: string): void { this.log('info',  msg); }
  warn  (msg: string): void { this.log('warn',  msg); }
  error (msg: string): void { this.log('error', msg); }
  tick  (msg: string): void { this.log('tick',  msg); }
}

