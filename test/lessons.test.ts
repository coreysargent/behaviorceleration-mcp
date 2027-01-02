import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseLesson, flatCards } from "../src/lessons/schema.ts";
import { CORE_JS, escapeHtml, renderLessonHtml } from "../src/lessons/html.ts";
import { decodeResults, encodeResults, lessonFingerprint, summarize } from "../src/lessons/results.ts";
import { createLesson, lessonResults, nextLesson, registerLessonTools, safeFileName } from "../src/lessons/tools.ts";

const sample = JSON.parse(readFileSync(path.join(import.meta.dir, "..", "examples", "sample-lesson.json"), "utf8"));
const lesson = parseLesson(sample);
const N = flatCards(lesson).length;
const M = lesson.exam.length;
const tmp = () => mkdtempSync(path.join(tmpdir(), "bc-lesson-"));

/** Run the page's own logic (the same code the HTML file ships) in a sandbox. */
function pageCore(): any {
  const ctx: any = { btoa: (s: string) => Buffer.from(s, "binary").toString("base64"), Math };
  vm.createContext(ctx);
  vm.runInContext(CORE_JS + "\nthis.BC = BC;", ctx);
  return ctx.BC;
}

describe("lesson validation", () => {
  test("the sample lesson is valid", () => {
    expect(lesson.units.length).toBe(2);
    expect(N).toBe(11);
  });
  const bad = (mutate: (l: any) => void) => {
    const l = structuredClone(sample);
    mutate(l);
    return () => parseLesson(l);
  };
  test("answer must be one of the choices", () => expect(bad((l) => (l.units[0].cards[0].answer = "Nope"))).toThrow(/answer must be exactly one/));
  test("choices must be unique", () => expect(bad((l) => (l.exam[0].choices = ["A", "a", "B"]))).toThrow(/unique/));
  test("2 to 6 choices", () => {
    expect(bad((l) => (l.exam[0].choices = ["Positive reinforcement"]))).toThrow();
    expect(bad((l) => (l.exam[0].choices = ["Positive reinforcement", "b", "c", "d", "e", "f", "g"]))).toThrow();
  });
  test("ids unique across cards and exam", () => expect(bad((l) => (l.exam[0].id = "r-pos"))).toThrow(/already used/));
  test("strings up to 600 characters", () => expect(bad((l) => (l.title = "x".repeat(601)))).toThrow());
  test("unknown top-level keys are refused", () => expect(bad((l) => (l.extra = 1))).toThrow());
});

describe("HTML file", () => {
  const evil = structuredClone(sample);
  evil.title = '</title><script>alert("t")</script>';
  evil.units[0].cards[0].ask = "<img src=x onerror=alert(1)></script><script>alert(2)</script> & \u2028";
  const html = renderLessonHtml(parseLesson(evil));

  test("escapes all lesson text", () => {
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain(escapeHtml(evil.title));
    // The embedded JSON can't close its script tag.
    const data = html.match(/<script id="lesson-data" type="application\/json">([\s\S]*?)<\/script>/)![1];
    expect(data).not.toMatch(/[<>]/);
    expect(JSON.parse(data).units[0].cards[0].ask).toBe(parseLesson(evil).units[0].cards[0].ask);
    expect(JSON.parse(data).units[0].cards[0].ask).toContain("<img src=x");
  });
  test("blocks network access and makes no requests", () => {
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("connect-src 'none'");
    expect(html).not.toMatch(/\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|importScripts)\s*\(/);
    expect(html).not.toMatch(/<(img|link|iframe|object|embed)\b[^>]*\b(src|href)=/i);
    // The only URL in the file is the SVG namespace, which is a name, not a request.
    const urls = html.match(/https?:\/\/[^\s"'<)]+/g) ?? [];
    expect(urls.every((u) => u.startsWith("http://www.w3.org/2000/svg"))).toBe(true);
  });
  test("scripts and styles carry a nonce", () => {
    const nonces = [...html.matchAll(/nonce="([^"]+)"/g)].map((m) => m[1]);
    expect(nonces.length).toBe(2);
    expect(nonces[0]).toBe(nonces[1]);
    expect(html).toContain(`'nonce-${nonces[0]}'`);
  });
  test("course note is off by default and on when asked", () => {
    expect(html).toContain('"courseNote":""');
    expect(renderLessonHtml(lesson, { courseNote: true })).toContain("BehaviorCeleration builds them to order");
  });
  test("has cards, sprint, quiz, progress chart and results", () => {
    for (const tab of ["learn", "sprint", "quiz", "progress", "results"]) expect(html).toContain(`data-tab="${tab}"`);
  });
});

describe("results codes", () => {
  const BC = pageCore();
  const state = {
    sprints: [{ correct: 8, wrong: 3 }, { correct: 14, wrong: 2 }, { correct: 21, wrong: 1 }],
    cardsSeen: Array.from({ length: N }, () => true),
    cardsMissed: Array.from({ length: N }, (_, i) => i === 1 || i === 9),
    cardsSlow: Array.from({ length: N }, (_, i) => i === 4),
    examAnswered: Array.from({ length: M }, () => true),
    examCorrect: Array.from({ length: M }, (_, i) => i !== 3),
  };

  test("the page computes the same lesson fingerprint as the server", () => {
    const html = renderLessonHtml(lesson);
    const data = html.match(/<script id="lesson-data" type="application\/json">([\s\S]*?)<\/script>/)![1];
    expect(BC.fnv1a(JSON.stringify(JSON.parse(data)))).toBe(lessonFingerprint(lesson));
  });
  test("a code made by the page decodes on the server", () => {
    const code = BC.encode(lessonFingerprint(lesson), state);
    expect(code).toBe(encodeResults(lessonFingerprint(lesson), state));
    expect(code.length).toBeLessThan(60);
    const r = decodeResults(code, lesson);
    expect(r.sprints).toEqual(state.sprints);
    expect(r.cardsMissed).toEqual(state.cardsMissed);
    const s = summarize(lesson, r);
    expect(s.missed_cards.map((c) => c.id)).toEqual(["r-neg", "chart"]);
    expect(s.slow_cards.map((c) => c.id)).toEqual(["ext"]);
    expect(s.missed_exam.map((q) => q.id)).toEqual(["q4"]);
    expect(s.exam.score_pct).toBe(75);
    expect(s.sprints.celeration).toMatch(/^x2\.63/);
  });
  test("typos, other lessons and junk are rejected", () => {
    const code = BC.encode(lessonFingerprint(lesson), state);
    const typo = code.slice(0, -3) + (code.at(-3) === "A" ? "B" : "A") + code.slice(-2);
    expect(() => decodeResults(typo, lesson)).toThrow(/typo|damaged|size/);
    const other = parseLesson({ ...sample, title: "Another lesson" });
    expect(() => decodeResults(code, other)).toThrow(/different lesson/);
    expect(() => decodeResults("hello", lesson)).toThrow(/starts with/);
    expect(() => decodeResults("BC1.<script>", lesson)).toThrow(/characters/);
  });
  test("slow flags need 3 s and twice the median", () => {
    const f = BC.slowFlags({ 0: [1000], 1: [1200], 2: [5000], 3: [2500] }, 5);
    expect([...f]).toEqual([false, false, true, false, null]);
  });
  test("hints fade 1 -> 0.5 -> 0 and come back after a miss", () => {
    expect(BC.nextHint(1, true)).toBe(0.5);
    expect(BC.nextHint(0.5, true)).toBe(0);
    expect(BC.nextHint(0, false)).toBe(1);
  });
  test("Learn finishes a unit, moves to the next one, then stops", () => {
    const u = [0, 0, 1, 1];
    expect(BC.nextCard(u, [false, false, false, false], 1)).toBe(0);
    expect(BC.nextCard(u, [true, false, false, false], 1)).toBe(1);
    expect(BC.nextCard(u, [true, true, false, false], 1)).toBe(2);
    expect(BC.nextCard(u, [false, true, true, true], 3)).toBe(0);
    expect(BC.nextCard(u, [true, true, true, true], 3)).toBe(-1);
  });
});

describe("tools", () => {
  test("create_lesson writes only into the chosen folder and won't overwrite by accident", () => {
    const dir = tmp();
    const r = createLesson({ lesson: sample, output_dir: dir, file_name: "../../etc/passwd" });
    expect(path.dirname(r.file)).toBe(dir);
    expect(path.basename(r.file)).toBe("etcpasswd.html");
    expect(() => createLesson({ lesson: sample, output_dir: dir, file_name: "../../etc/passwd" })).toThrow(/already exists/);
    expect(createLesson({ lesson: sample, output_dir: dir, file_name: "etcpasswd", overwrite: true }).ok).toBe(true);
    expect(() => createLesson({ lesson: sample, output_dir: "relative/dir" })).toThrow(/absolute/);
    expect(() => createLesson({ lesson: sample, output_dir: path.join(dir, "missing") })).toThrow(/doesn't exist/);
    const prev = process.env.BEHAVIORCELERATION_LESSON_DIR;
    delete process.env.BEHAVIORCELERATION_LESSON_DIR;
    expect(() => createLesson({ lesson: sample })).toThrow(/output_dir/);
    if (prev) process.env.BEHAVIORCELERATION_LESSON_DIR = prev;
    rmSync(dir, { recursive: true });
  });
  test("file names are cleaned", () => {
    expect(safeFileName(undefined, "Café: Basics / 101")).toBe("cafe-basics-101.html");
    expect(safeFileName("..", "x")).toBe("lesson.html");
  });
  test("lesson_results and next_lesson read the file create_lesson wrote", () => {
    const dir = tmp();
    const { file } = createLesson({ lesson: sample, output_dir: dir });
    const code = encodeResults(lessonFingerprint(lesson), {
      sprints: [{ correct: 12, wrong: 2 }],
      cardsSeen: Array(N).fill(true),
      cardsMissed: Array.from({ length: N }, (_, i) => i === 0),
      cardsSlow: Array(N).fill(false),
      examAnswered: Array(M).fill(true),
      examCorrect: Array(M).fill(true),
    });
    const res = lessonResults({ code, lesson_file: file });
    expect(res.missed_cards[0].id).toBe("r-pos");
    const next = nextLesson({ code, lesson_file: file });
    expect(next.focus.map((f: any) => f.id)).toEqual(["r-pos"]);
    expect(next.instructions.join(" ")).toContain("create_lesson");
    const notLesson = path.join(dir, "other.html");
    writeFileSync(notLesson, "<html><script id=\"lesson-data\" type=\"application/json\">{}</script></html>");
    expect(() => lessonResults({ code, lesson_file: notLesson })).toThrow(/isn't a lesson/);
    rmSync(dir, { recursive: true });
  });

  test("over MCP: the 3 tools are listed and errors come back as tool errors", async () => {
    const server = new McpServer({ name: "t", version: "0" });
    registerLessonTools(server);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "c", version: "0" });
    await client.connect(b);
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["create_lesson", "lesson_results", "next_lesson"]);
    const dir = tmp();
    const made = await client.callTool({ name: "create_lesson", arguments: { lesson: sample, output_dir: dir } });
    expect(made.isError).toBeFalsy();
    expect(existsSync(JSON.parse((made.content as any)[0].text).file)).toBe(true);
    const bad = await client.callTool({ name: "create_lesson", arguments: { lesson: { title: "x" }, output_dir: dir } });
    expect(bad.isError).toBe(true);
    await client.close();
    rmSync(dir, { recursive: true });
  });
});
