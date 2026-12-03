// Collects phase durations for the Server-Timing response header, so slow storefront renders
// can be broken down from the browser or curl without log access.
export class ServerTiming {
  private readonly entries: Array<[string, number]> = [];
  private readonly startedAt = performance.now();
  private last = this.startedAt;

  mark(name: string): void {
    const now = performance.now();
    this.entries.push([name, now - this.last]);
    this.last = now;
  }

  header(): string {
    const total = performance.now() - this.startedAt;
    return [...this.entries, ['total', total] as [string, number]]
      .map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`)
      .join(', ');
  }
}
