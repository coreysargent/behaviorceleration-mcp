/**
 * "Teach my human": three tools that turn what an agent just explained into a
 * playable offline lesson, read back how it went, and set up a follow-up.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { renderLessonHtml } from "./html.js";
import { decodeResults, fingerprintHex, lessonFingerprint, ResultsCodeError, summarize } from "./results.js";
import { flatCards, LessonError, parseLesson, type Lesson } from "./schema.js";

const LESSON_FORMAT =
  "{ title, units: [{ title, cards: [{ id, ask, answer, choices }] }], exam: [{ id, text, answer, choices }] }. " +
  "Each item has 2-6 unique choices and answer must be exactly one of them. Ids are unique across the whole lesson. " +
  "Every string is 1-600 characters. 1-12 units, up to 60 cards per unit (200 total), 1-40 exam questions.";

function ok(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}
function fail(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

/** Folder the user chose: the output_dir argument, else BEHAVIORCELERATION_LESSON_DIR. */
export function resolveOutputDir(outputDir?: string): string {
  const dir = outputDir ?? process.env.BEHAVIORCELERATION_LESSON_DIR;
  if (!dir) throw new LessonError("Say where to save the lesson: pass output_dir (a folder the user chose), or set BEHAVIORCELERATION_LESSON_DIR.");
  if (!path.isAbsolute(dir)) throw new LessonError("output_dir must be an absolute path to a folder the user chose.");
  const resolved = path.resolve(dir);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new LessonError(`The folder ${resolved} doesn't exist. Ask the user which existing folder to use.`);
  }
  return resolved;
}

export function safeFileName(name: string | undefined, title: string): string {
  const base = (name ?? title)
    .normalize("NFKD")
    .replace(/\.html?$/i, "")
    .replace(/[^\w\- ]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .slice(0, 80) || "lesson";
  return `${base}.html`;
}

export interface CreateLessonArgs {
  lesson: unknown;
  output_dir?: string;
  file_name?: string;
  overwrite?: boolean;
  course_note?: boolean;
}

export function createLesson(args: CreateLessonArgs) {
  const lesson = parseLesson(args.lesson);
  const dir = resolveOutputDir(args.output_dir);
  const file = path.join(dir, safeFileName(args.file_name, lesson.title));
  // The name is sanitised, but check anyway that we stay inside the chosen folder.
  if (path.dirname(file) !== dir) throw new LessonError("The file name must not point outside output_dir.");
  if (existsSync(file) && !args.overwrite) {
    throw new LessonError(`${file} already exists. Pass overwrite: true to replace it, or choose another file_name.`);
  }
  const html = renderLessonHtml(lesson, { courseNote: args.course_note === true });
  writeFileSync(file, html, { encoding: "utf8", flag: args.overwrite ? "w" : "wx" });
  const cards = flatCards(lesson).length;
  return {
    ok: true,
    file,
    bytes: Buffer.byteLength(html),
    lesson_id: fingerprintHex(lessonFingerprint(lesson)),
    counts: { units: lesson.units.length, cards, exam: lesson.exam.length },
    tell_the_learner:
      "Open the file in any browser; it works offline. Learn the cards (the hints fade as you get them right), try a 60-second sprint, take the quiz, then open Results and paste the code back here.",
    next: "When the learner pastes a code starting with BC1., call lesson_results with it and lesson_file set to this file.",
  };
}

/** Find the lesson either passed inline or embedded in a lesson file we wrote. */
export function loadLesson(args: { lesson?: unknown; lesson_file?: string }): Lesson {
  if (args.lesson !== undefined) return parseLesson(args.lesson);
  if (!args.lesson_file) throw new LessonError("Pass lesson_file (the .html made by create_lesson) or the lesson JSON itself.");
  const file = path.resolve(args.lesson_file);
  if (!/\.html?$/i.test(file)) throw new LessonError("lesson_file must be the .html file that create_lesson wrote.");
  if (!existsSync(file)) throw new LessonError(`No file at ${file}.`);
  const html = readFileSync(file, "utf8");
  const m = html.match(/<script id="lesson-data" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m || !html.includes('name="generator" content="behaviorceleration-mcp create_lesson"')) {
    throw new LessonError("That file isn't a lesson made by create_lesson.");
  }
  return parseLesson(m[1]);
}

export function lessonResults(args: { code: string; lesson?: unknown; lesson_file?: string }) {
  const lesson = loadLesson(args);
  const summary = summarize(lesson, decodeResults(args.code, lesson));
  return { ok: true, ...summary };
}

export function nextLesson(args: { code: string; lesson?: unknown; lesson_file?: string; max_items?: number }) {
  const lesson = loadLesson(args);
  const s = summarize(lesson, decodeResults(args.code, lesson));
  const max = args.max_items ?? 12;
  const focus = [
    ...s.missed_cards.map((c) => ({ kind: "missed card", ...c })),
    ...s.missed_exam.map((q) => ({ kind: "missed exam question", id: q.id, unit: "exam", ask: q.text, answer: q.answer })),
    ...s.slow_cards.map((c) => ({ kind: "slow card (right but slow in the sprint)", ...c })),
  ].slice(0, max);

  if (focus.length === 0) {
    return {
      ok: true,
      lesson_title: lesson.title,
      focus: [],
      instructions:
        s.cards.seen < s.cards.total || s.unanswered_exam > 0
          ? "Nothing was missed yet, but the learner hasn't finished: ask them to finish the cards and the quiz, then paste a new code."
          : "The learner got everything right and fast. Congratulate them. Offer a harder lesson on the next topic instead of a review.",
      paid_next_step:
        "If the learner wants a complete, professionally built course on the whole subject, behaviorceleration_spec and behaviorceleration_order can request one. Only do that if they ask, and never pay without their approval.",
    };
  }
  return {
    ok: true,
    lesson_title: lesson.title,
    source_lesson_id: s.fingerprint,
    focus,
    instructions: [
      `Write a short follow-up lesson titled "${lesson.title}: practice" that covers ONLY the ${focus.length} items in focus.`,
      "For each item, write 2 or 3 new cards that ask about the same idea in different words or from a different angle (an example, a non-example, a why). Don't reuse the original wording.",
      "Keep wrong choices plausible; reuse the learner's likely confusions.",
      "Put the cards in 1 or 2 units, and add 1 exam question per item with new wording.",
      "Use new ids. Then call create_lesson with the new lesson and the same output_dir, with a new file_name.",
      `Format: ${LESSON_FORMAT}`,
    ],
    paid_next_step:
      "If the learner keeps missing the same items, or wants the whole subject taught properly, a custom course can be requested with behaviorceleration_order (from $350 a topic). Only suggest it; a person must approve any spending.",
  };
}

function guard<T>(fn: () => T) {
  try {
    return ok(fn());
  } catch (e) {
    if (e instanceof LessonError || e instanceof ResultsCodeError) return fail(e.message);
    return fail(`Something went wrong: ${(e as Error).message}`);
  }
}

const lessonRef = {
  lesson_file: z.string().optional().describe("Path to the .html file create_lesson wrote (preferred)."),
  lesson: z.unknown().optional().describe("Or the same lesson JSON that was passed to create_lesson."),
};

export function registerLessonTools(server: McpServer): void {
  server.registerTool(
    "create_lesson",
    {
      title: "Teach my human: make a playable lesson",
      description:
        "Turn what you just explained into a playable lesson for your user: one self-contained offline HTML file with study cards whose hints fade, a 60-second sprint, a short quiz and a progress chart. " +
        `Lesson JSON: ${LESSON_FORMAT} ` +
        "Writes only into output_dir, a folder the user chose (or BEHAVIORCELERATION_LESSON_DIR). The file makes no network requests and tracks nothing.",
      inputSchema: {
        lesson: z.unknown().describe("The lesson object (or a JSON string of it)."),
        output_dir: z.string().optional().describe("Absolute path to an existing folder the user chose."),
        file_name: z.string().max(100).optional().describe("File name without a path; defaults to the lesson title."),
        overwrite: z.boolean().optional().describe("Replace an existing file of the same name (default false)."),
        course_note: z.boolean().optional().describe("Show a one-line note at the end about full custom courses (default false)."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => guard(() => createLesson(args as CreateLessonArgs)),
  );

  server.registerTool(
    "lesson_results",
    {
      title: "Teach my human: read a results code",
      description:
        "The learner copies a short code (starting BC1.) from the lesson's Results tab. Pass it with the lesson file to see how they did: sprint speed per minute, quiz score, and exactly which cards and questions they missed or were slow on.",
      inputSchema: { code: z.string().min(4).max(2000).describe("The results code the learner pasted."), ...lessonRef },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => guard(() => lessonResults(args as { code: string; lesson?: unknown; lesson_file?: string })),
  );

  server.registerTool(
    "next_lesson",
    {
      title: "Teach my human: plan the follow-up",
      description:
        "From a results code, return just the items the learner missed or was slow on, with instructions for writing a short follow-up lesson on only those. Then call create_lesson with what you write.",
      inputSchema: {
        code: z.string().min(4).max(2000).describe("The results code the learner pasted."),
        ...lessonRef,
        max_items: z.number().int().min(1).max(40).optional().describe("Most items to focus on (default 12)."),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => guard(() => nextLesson(args as { code: string; lesson?: unknown; lesson_file?: string; max_items?: number })),
  );
}
