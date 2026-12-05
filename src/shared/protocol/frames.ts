// Terminal output from the manager to a page goes as a compact binary frame rather than JSON:
// no escaping of the terminal's control characters, no parse on either side.
// Layout: [1 byte kind][1 byte length of the session id][session id, UTF-8][data, UTF-8].
// Works in Node and in browsers (TextEncoder / TextDecoder).

export const FRAME_OUTPUT = 1;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeOutputFrame(sessionId: string, data: string): Uint8Array {
  const id = encoder.encode(sessionId);
  if (id.length > 255) throw new Error('session id too long for a frame');
  const body = encoder.encode(data);
  const frame = new Uint8Array(2 + id.length + body.length);
  frame[0] = FRAME_OUTPUT;
  frame[1] = id.length;
  frame.set(id, 2);
  frame.set(body, 2 + id.length);
  return frame;
}

export function decodeFrame(frame: Uint8Array): { kind: 'output'; sessionId: string; data: string } | undefined {
  if (frame.length < 2 || frame[0] !== FRAME_OUTPUT) return undefined;
  const length = frame[1]!;
  if (frame.length < 2 + length) return undefined;
  return { kind: 'output', sessionId: decoder.decode(frame.subarray(2, 2 + length)), data: decoder.decode(frame.subarray(2 + length)) };
}
