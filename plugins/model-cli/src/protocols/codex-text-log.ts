// Older Codex logs can switch between response items and legacy events, or
// write both for the same text. Never choose one representation for a whole
// file. Match only adjacent opposite records in the same turn, one to one.
export class CodexTextLog<T> {
  readonly items: T[] = [];
  private previous?: { role:string; text:string; turn:string; event:boolean } | undefined;

  append(value:T, role:string, text:string, turn:string, event:boolean) {
    const last = this.previous;
    if (last && last.turn === turn && last.role === role && last.text === text && last.event !== event) {
      if (!event) this.items[this.items.length - 1] = value;
      this.previous = undefined;
      return;
    }
    this.items.push(value);
    this.previous = { role,text,turn,event };
  }
}
