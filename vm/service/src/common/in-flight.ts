// Coalesce overlapping work only. A later request always reads the current state.
export class InFlight<T> {
  private readonly pending = new Map<string, Promise<T>>();

  run(key: string, load: () => Promise<T>): Promise<T> {
    const current = this.pending.get(key);
    if (current) return current;
    const result = load().finally(() => this.pending.delete(key));
    this.pending.set(key, result);
    return result;
  }
}
