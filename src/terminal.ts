// A terminal that shows a program and keeps its recent output, so failures can be explained.
import * as vscode from 'vscode';
import { Command } from './core';
import { Running } from './process';

const KEEP = 256 * 1024;

export class ProgramTerminal implements vscode.Pseudoterminal {
  private readonly writer = new vscode.EventEmitter<string>();
  private readonly closer = new vscode.EventEmitter<number | void>();
  readonly onDidWrite = this.writer.event;
  readonly onDidClose = this.closer.event;
  /** Exit code; undefined if the program could not start or was closed. */
  readonly done: Promise<number | undefined>;
  output = '';
  private program: Running | undefined;
  private finish!: (code: number | undefined) => void;
  private line = '';
  private ended = false;

  constructor(
    private readonly command: Command,
    private readonly options: { cwd: string; env?: NodeJS.ProcessEnv; /** Close when finished, as tasks expect. */ close?: boolean },
    private readonly onOutput?: (text: string) => void,
  ) {
    this.done = new Promise((resolve) => (this.finish = resolve));
  }

  get stopped(): boolean {
    return this.program?.stopped ?? true;
  }

  open(size: vscode.TerminalDimensions | undefined): void {
    if (this.ended) return;
    const env = { COLUMNS: String(size?.columns ?? 80), ...this.options.env };
    this.program = new Running(this.command, { cwd: this.options.cwd, env }, (text) => {
      this.output = (this.output + text).slice(-KEEP);
      this.writer.fire(text.replace(/\r?\n/g, '\r\n'));
      this.onOutput?.(text);
    });
    void this.program.done.then((code) => {
      this.ended = true;
      this.finish(code);
      if (this.options.close) this.closer.fire(code ?? 1);
    });
  }

  close(): void {
    void this.stop();
  }

  async stop(): Promise<void> {
    if (!this.program) {
      this.ended = true;
      this.finish(undefined);
    }
    await this.program?.stop();
  }

  /** There is no real terminal behind the program, so line editing happens here. */
  handleInput(data: string): void {
    if (this.ended || !this.program) return;
    if (data === '\x03') {
      this.writer.fire('^C\r\n');
      return void this.stop();
    }
    if (data === '\x04') return this.program.endInput();
    if (data.startsWith('\x1b')) return; // arrow keys and the like
    const secret = /(password|passphrase|token|secret|api key)[^\n]*:\s*$/i.test(this.output.slice(-200));
    for (const char of data.replace(/\r\n/g, '\r')) {
      if (char === '\r' || char === '\n') {
        this.program.write(`${this.line}\n`);
        this.line = '';
        this.writer.fire('\r\n');
      } else if (char === '\x7f' || char === '\b') {
        if (this.line && !secret) this.writer.fire('\b \b');
        this.line = this.line.slice(0, -1);
      } else if (char >= ' ') {
        this.line += char;
        if (!secret) this.writer.fire(char);
      }
    }
  }
}
