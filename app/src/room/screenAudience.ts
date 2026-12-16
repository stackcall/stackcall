export const WATCH_TOPIC = 'stackcall.assistindo';
export const WATCH_ATTRIBUTE = 'stackcall.recursos';
export const WATCH_RESOURCE = 'assistindo';
export const WATCH_HEARTBEAT_MS = 20_000;
export const WATCH_EXPIRY_MS = 45_000;
export const WATCH_GRACE_MS = 5_000;

export const supportsWatching = (attributes: Readonly<Record<string, string>>) =>
  attributes[WATCH_ATTRIBUTE]?.split(',').includes(WATCH_RESOURCE) ?? false;

export class ScreenAudience {
  // A grid viewer has one independent heartbeat per visible screen.
  private viewers = new Map<string, Map<string, number>>();

  announce(viewer: string, screen: string, watching: boolean, now: number): boolean {
    const screens = this.viewers.get(viewer) ?? new Map<string, number>();
    if (!watching) {
      const changed = screens.delete(screen);
      if (!screens.size) this.leave(viewer);
      return changed;
    }
    const changed = !screens.has(screen);
    screens.set(screen, now + WATCH_EXPIRY_MS);
    this.viewers.set(viewer, screens);
    return changed;
  }

  leave(viewer: string): boolean {
    return this.viewers.delete(viewer);
  }

  has(viewer: string): boolean {
    return this.viewers.has(viewer);
  }

  watching(viewer: string, screen: string): boolean {
    return this.viewers.get(viewer)?.has(screen) ?? false;
  }

  expire(now: number): boolean {
    let changed = false;
    for (const [viewer, screens] of this.viewers) {
      for (const [screen, until] of screens) {
        if (until <= now) {
          screens.delete(screen);
          changed = true;
        }
      }
      if (!screens.size) this.leave(viewer);
    }
    return changed;
  }

  nextExpiry(): number {
    let next = Infinity;
    for (const screens of this.viewers.values()) {
      for (const until of screens.values()) next = Math.min(next, until);
    }
    return next;
  }

  count(screen: string): number {
    let total = 0;
    for (const screens of this.viewers.values()) if (screens.has(screen)) total++;
    return total;
  }

  canPause(screen: string, viewers: Iterable<{ attributes: Readonly<Record<string, string>> }>): boolean {
    return this.count(screen) === 0 && [...viewers].every((viewer) => supportsWatching(viewer.attributes));
  }
}
