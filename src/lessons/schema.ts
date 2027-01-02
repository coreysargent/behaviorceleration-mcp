/**
 * Lesson format — the same shape as a paid BehaviorCeleration study app:
 * { title, units: [{ title, cards: [{ id, ask, answer, choices }] }], exam: [{ id, text, answer, choices }] }
 */
import { z } from "zod";

export const MAX_TEXT = 600;

const text = z.string().trim().min(1).max(MAX_TEXT);
const choices = z.array(text).min(2).max(6);

export const cardSchema = z.object({ id: text, ask: text, answer: text, choices });
export const examItemSchema = z.object({ id: text, text, answer: text, choices });
export const unitSchema = z.object({ title: text, cards: z.array(cardSchema).min(1).max(60) });

export const lessonSchema = z
  .object({
    title: text,
    units: z.array(unitSchema).min(1).max(12),
    exam: z.array(examItemSchema).min(1).max(40),
  })
  .strict()
  .superRefine((lesson, ctx) => {
    const seen = new Map<string, string>();
    const checkItem = (id: string, answer: string, list: string[], path: (string | number)[]) => {
      const prior = seen.get(id);
      if (prior) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, "id"], message: `id "${id}" is already used by ${prior}` });
      else seen.set(id, path.join("."));
      const lower = list.map((c) => c.toLowerCase());
      if (new Set(lower).size !== list.length) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, "choices"], message: "choices must be unique" });
      }
      if (!list.includes(answer)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, "answer"], message: "answer must be exactly one of the choices" });
      }
    };
    lesson.units.forEach((u, ui) =>
      u.cards.forEach((c, ci) => checkItem(c.id, c.answer, c.choices, ["units", ui, "cards", ci])),
    );
    lesson.exam.forEach((q, qi) => checkItem(q.id, q.answer, q.choices, ["exam", qi]));
    const cardCount = lesson.units.reduce((s, u) => s + u.cards.length, 0);
    if (cardCount > 200) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["units"], message: "a lesson holds at most 200 cards" });
  });

export type Lesson = z.infer<typeof lessonSchema>;
export type Card = z.infer<typeof cardSchema>;
export type ExamItem = z.infer<typeof examItemSchema>;

/** Validate and normalise (trimmed strings, known keys only). Throws a readable error. */
export function parseLesson(input: unknown): Lesson {
  const r = lessonSchema.safeParse(typeof input === "string" ? safeJson(input) : input);
  if (!r.success) {
    const lines = r.error.issues.slice(0, 12).map((i) => `- ${i.path.join(".") || "(lesson)"}: ${i.message}`);
    throw new LessonError(`The lesson JSON is not valid:\n${lines.join("\n")}`);
  }
  return r.data;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    throw new LessonError("The lesson is not valid JSON.");
  }
}

export class LessonError extends Error {}

/** Cards in play order (unit by unit). Results codes refer to these positions. */
export function flatCards(lesson: Lesson): (Card & { unit: string })[] {
  return lesson.units.flatMap((u) => u.cards.map((c) => ({ ...c, unit: u.title })));
}
