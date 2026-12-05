// Lines from a stream, each at most a set size: a longer one is refused rather than kept growing.

/** The longest line (message) taken: far more than any tool call needs. */
export const MAX_LINE_BYTES = 8 * 1024 * 1024;

export class LineReader {
  private parts: Buffer[] = [];
  private size = 0;
  private done = false;
  private readonly onLine: (line: string) => void;
  private readonly onTooLong: () => void;
  private readonly max: number;

  constructor(onLine: (line: string) => void, onTooLong: () => void, max = MAX_LINE_BYTES) {
    this.onLine = onLine;
    this.onTooLong = onTooLong;
    this.max = max;
  }

  push(chunk: Buffer): void {
    let start = 0;
    while (!this.done) {
      const nl = chunk.indexOf(0x0a, start);
      const piece = chunk.subarray(start, nl < 0 ? chunk.length : nl);
      if (this.size + piece.length > this.max) {
        this.done = true;
        this.parts = [];
        this.onTooLong();
        return;
      }
      this.parts.push(piece);
      this.size += piece.length;
      if (nl < 0) return;
      const line = Buffer.concat(this.parts).toString('utf8').replace(/\r$/, '');
      this.parts = [];
      this.size = 0;
      this.onLine(line);
      start = nl + 1;
    }
  }

  end(): void {
    if (this.done || !this.size) return;
    const line = Buffer.concat(this.parts).toString('utf8');
    this.parts = [];
    this.size = 0;
    this.onLine(line);
  }
}
