/**
 * Results codes. The lesson page builds a short code the learner copies back to
 * their agent. It holds no personal data: which cards were missed or slow,
 * which exam questions were right, and the last few 60-second sprint counts.
 *
 * Layout (bytes, then base64url, prefixed "BC1."):
 *   [0]      version (1)
 *   [1..4]   lesson fingerprint, uint32 big-endian
 *   [5]      sprint tries T (0..6), then T x (correct, wrong) as uint8
 *   bitsets  cardsSeen, cardsMissed, cardsSlow  (ceil(N/8) bytes each)
 *            examAnswered, examCorrect          (ceil(M/8) bytes each)
 *   last 2   checksum: low 16 bits of fnv1a over everything before it
 *
 * The browser side of this lives in html.ts (RESULTS_JS) and must stay in step;
 * a test runs that code and decodes its output here.
 */
import { flatCards, type Lesson } from "./schema.js";

export const CODE_PREFIX = "BC1.";

export function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function fnvBytes(b: Uint8Array): number {
  let h = 0x811c9dc5;
  for (const x of b) {
    h ^= x;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Stable id for a lesson: the same JSON text the page embeds and hashes. */
export function lessonFingerprint(lesson: Lesson): number {
  return fnv1a(JSON.stringify(lesson));
}

export function fingerprintHex(fp: number): string {
  return fp.toString(16).padStart(8, "0");
}

export interface LessonState {
  sprints: { correct: number; wrong: number }[];
  cardsSeen: boolean[];
  cardsMissed: boolean[];
  cardsSlow: boolean[];
  examAnswered: boolean[];
  examCorrect: boolean[];
}

export function encodeResults(fp: number, s: LessonState): string {
  const n = s.cardsSeen.length;
  const m = s.examAnswered.length;
  const sprints = s.sprints.slice(-6);
  const bytes: number[] = [1, (fp >>> 24) & 255, (fp >>> 16) & 255, (fp >>> 8) & 255, fp & 255, sprints.length];
  for (const t of sprints) bytes.push(Math.min(255, t.correct), Math.min(255, t.wrong));
  const bits = (arr: boolean[], len: number) => {
    const out = new Array(Math.ceil(len / 8)).fill(0);
    arr.forEach((v, i) => { if (v) out[i >> 3] |= 1 << (i & 7); });
    bytes.push(...out);
  };
  bits(s.cardsSeen, n); bits(s.cardsMissed, n); bits(s.cardsSlow, n);
  bits(s.examAnswered, m); bits(s.examCorrect, m);
  const sum = fnvBytes(Uint8Array.from(bytes)) & 0xffff;
  bytes.push(sum >> 8, sum & 255);
  return CODE_PREFIX + Buffer.from(bytes).toString("base64url");
}

export class ResultsCodeError extends Error {}

export interface DecodedResults extends LessonState {
  fingerprint: number;
}

export function decodeResults(code: string, lesson: Lesson): DecodedResults {
  const clean = code.trim().replace(/\s+/g, "");
  if (!clean.startsWith(CODE_PREFIX)) throw new ResultsCodeError(`A results code starts with "${CODE_PREFIX}".`);
  const body = clean.slice(CODE_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) throw new ResultsCodeError("The results code has characters that don't belong in it. Ask the learner to copy it again.");
  const b = Uint8Array.from(Buffer.from(body, "base64url"));
  if (b.length < 8) throw new ResultsCodeError("The results code is too short. Ask the learner to copy it again.");
  const sum = fnvBytes(b.subarray(0, b.length - 2)) & 0xffff;
  if (((b[b.length - 2] << 8) | b[b.length - 1]) !== sum) {
    throw new ResultsCodeError("The results code has a typo (checksum mismatch). Ask the learner to copy it again.");
  }
  if (b[0] !== 1) throw new ResultsCodeError(`Unsupported results code version ${b[0]}.`);
  const fp = ((b[1] << 24) | (b[2] << 16) | (b[3] << 8) | b[4]) >>> 0;
  const expected = lessonFingerprint(lesson);
  if (fp !== expected) {
    throw new ResultsCodeError(
      `This results code belongs to a different lesson (code ${fingerprintHex(fp)}, lesson ${fingerprintHex(expected)}). Pass the lesson the learner actually used.`,
    );
  }
  let p = 5;
  const t = b[p++];
  if (t > 6) throw new ResultsCodeError("The results code is damaged.");
  const sprints: { correct: number; wrong: number }[] = [];
  for (let i = 0; i < t; i++) sprints.push({ correct: b[p++], wrong: b[p++] });
  const n = flatCards(lesson).length;
  const m = lesson.exam.length;
  const read = (len: number) => {
    const nb = Math.ceil(len / 8);
    const out: boolean[] = [];
    for (let i = 0; i < len; i++) out.push(((b[p + (i >> 3)] ?? 0) >> (i & 7) & 1) === 1);
    p += nb;
    return out;
  };
  const cardsSeen = read(n), cardsMissed = read(n), cardsSlow = read(n);
  const examAnswered = read(m), examCorrect = read(m);
  if (p !== b.length - 2) throw new ResultsCodeError("The results code doesn't fit this lesson's size. Pass the lesson the learner actually used.");
  return { fingerprint: fp, sprints, cardsSeen, cardsMissed, cardsSlow, examAnswered, examCorrect };
}

export interface ResultsSummary {
  lesson_title: string;
  fingerprint: string;
  cards: { total: number; seen: number; missed: number; slow: number };
  exam: { total: number; answered: number; correct: number; score_pct: number | null };
  sprints: { tries: number; latest?: { correct_per_min: number; wrong_per_min: number }; best_correct_per_min?: number; celeration?: string };
  missed_cards: { id: string; unit: string; ask: string; answer: string }[];
  slow_cards: { id: string; unit: string; ask: string; answer: string }[];
  missed_exam: { id: string; text: string; answer: string }[];
  unanswered_exam: number;
}

export function summarize(lesson: Lesson, r: DecodedResults): ResultsSummary {
  const cards = flatCards(lesson);
  const pick = (flags: boolean[]) =>
    cards.filter((_, i) => flags[i]).map((c) => ({ id: c.id, unit: c.unit, ask: c.ask, answer: c.answer }));
  const slowOnly = r.cardsSlow.map((s, i) => s && !r.cardsMissed[i]);
  const answered = r.examAnswered.filter(Boolean).length;
  const correct = r.examCorrect.filter((c, i) => c && r.examAnswered[i]).length;
  const latest = r.sprints[r.sprints.length - 1];
  const first = r.sprints[0];
  let celeration: string | undefined;
  if (first && latest && r.sprints.length >= 2 && first.correct > 0) {
    const x = latest.correct / first.correct;
    celeration = x >= 1 ? `x${x.toFixed(2)} correct per minute from first to latest sprint` : `/${(1 / Math.max(x, 0.01)).toFixed(2)} correct per minute from first to latest sprint`;
  }
  return {
    lesson_title: lesson.title,
    fingerprint: fingerprintHex(r.fingerprint),
    cards: { total: cards.length, seen: r.cardsSeen.filter(Boolean).length, missed: r.cardsMissed.filter(Boolean).length, slow: slowOnly.filter(Boolean).length },
    exam: { total: lesson.exam.length, answered, correct, score_pct: answered ? Math.round((correct / lesson.exam.length) * 100) : null },
    sprints: {
      tries: r.sprints.length,
      latest: latest ? { correct_per_min: latest.correct, wrong_per_min: latest.wrong } : undefined,
      best_correct_per_min: r.sprints.length ? Math.max(...r.sprints.map((s) => s.correct)) : undefined,
      celeration,
    },
    missed_cards: pick(r.cardsMissed),
    slow_cards: pick(slowOnly),
    missed_exam: lesson.exam.filter((_, i) => r.examAnswered[i] && !r.examCorrect[i]).map((q) => ({ id: q.id, text: q.text, answer: q.answer })),
    unanswered_exam: lesson.exam.length - answered,
  };
}
