// 类似 vue-router 的内存历史：push / replace / go / back / forward，以及当前位置订阅。
// 每个窗口各建一个实例；这里不 import NSH，也不把页面 UI 状态塞入历史条目。

import { parseRoute } from "./routeTable";
import type { ShellRouteLocation } from "./routeTable";

export type NavigationAction = "push" | "replace" | "back" | "forward";
export type NavigationListener = (
  current: ShellRouteLocation,
  action: NavigationAction,
) => void;

export interface ShellRouter {
  readonly current: ShellRouteLocation;
  readonly entries: readonly ShellRouteLocation[];
  readonly index: number;
  readonly canBack: boolean;
  readonly canForward: boolean;
  push(target: string): ShellRouteLocation;
  replace(target: string): ShellRouteLocation;
  go(delta: number): boolean;
  back(): boolean;
  forward(): boolean;
  subscribe(listener: NavigationListener): () => void;
}

class MemoryHistoryRouter implements ShellRouter {
  private history: ShellRouteLocation[];
  private cursor = 0;
  private readonly listeners = new Set<NavigationListener>();
  private readonly limit: number;

  constructor(initialPath: string, limit = 100) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("history limit 必须是正整数");
    this.limit = limit;
    this.history = [parseRoute(initialPath)];
  }

  get current(): ShellRouteLocation {
    return this.history[this.cursor];
  }

  get entries(): readonly ShellRouteLocation[] {
    return this.history.slice();
  }

  get index(): number {
    return this.cursor;
  }

  get canBack(): boolean {
    return this.cursor > 0;
  }

  get canForward(): boolean {
    return this.cursor < this.history.length - 1;
  }

  push(target: string): ShellRouteLocation {
    const next = parseRoute(target);
    if (next.path === this.current.path) return this.current;
    this.history = this.history.slice(0, this.cursor + 1);
    this.history.push(next);
    if (this.history.length > this.limit) this.history.shift();
    this.cursor = this.history.length - 1;
    this.emit("push");
    return next;
  }

  replace(target: string): ShellRouteLocation {
    const next = parseRoute(target);
    this.history[this.cursor] = next;
    this.emit("replace");
    return next;
  }

  go(delta: number): boolean {
    if (!Number.isInteger(delta)) throw new RangeError("go(delta) 的 delta 必须是整数");
    const next = this.cursor + delta;
    if (delta === 0 || next < 0 || next >= this.history.length) return false;
    const action: NavigationAction = delta < 0 ? "back" : "forward";
    this.cursor = next;
    this.emit(action);
    return true;
  }

  back(): boolean {
    return this.go(-1);
  }

  forward(): boolean {
    return this.go(1);
  }

  subscribe(listener: NavigationListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(action: NavigationAction): void {
    for (const listener of [...this.listeners]) listener(this.current, action);
  }
}

export function createRouter(initialPath = "/agenda", historyLimit = 100): ShellRouter {
  return new MemoryHistoryRouter(initialPath, historyLimit);
}