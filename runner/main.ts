// Software Factory – Runner
// Läuft dauerhaft auf dem Server. Holt GitHub Issues mit dem Label "factory",
// startet pro Issue einen Docker-Container mit Claude Code und hält Labels und Board aktuell.
// Er schreibt selbst nie Code. Das macht der Agent im Container.

import {
  appendFileSync, closeSync, constants, existsSync, fchownSync, fstatSync, mkdirSync, openSync, readFileSync, readSync,
  rmSync, statSync, writeFileSync, writeSync, chownSync, renameSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

export type Config = {
  repos: string[];
  label: string;
  /** Wie viele Agent-Läufe gleichzeitig, über alle Phasen und Repos (Prüfung, Bau, Abnahme, Verbesserung) */
  maxParallel: number;
  model: string;
  workflow: string;
  pollSeconds: number;
  jobTimeoutMinutes: number;
  image: string;
  dataDir: string;
  containerMemory: string;
  /** CPU-Grenze pro Agent-Container (docker --cpus, z. B. "1.5"). Leer = unbegrenzt. */
  containerCpus?: string;
  /** Wie viele Browser-Tests gleichzeitig laufen (E2E_WORKERS im Container). Wirkt nur, wenn die playwright.config des Repos die Variable liest. */
  e2eWorkers?: number;
  /** Wie oft die Abnahme zurück in die Entwicklung geben darf. Danach entscheidet der Mensch. */
  maxReworks: number;
  /** Modell für das Code-Review zwischen Bau und Abnahme, z. B. "opus". Leer = kein Code-Review. */
  inspectModel?: string;
  /** Kollidiert ein PR im Review mit dem Standard-Branch, löst ein Bau-Lauf den Konflikt. Standard: aus */
  resolveConflicts?: boolean;
  /**
   * Automatischer Merge je Repo ("besitzer/repo"). Nur mit `inspectModel`. Standard: aus.
   * `manual` = weitere Pfade (reguläre Ausdrücke), die immer der Mensch mergt. `checks` = müssen in .factory/setup.json stehen und grün sein.
   * `ci` = Namen der Pflicht-Jobs auf GitHub, `ignore` = Pfade, bei denen die CI nicht startet.
   */
  autoMerge?: Record<string, { on: boolean; manual?: string[]; checks?: string[]; ci?: { required: string[]; ignore?: string[] } }>;
  /** GitHub-Nutzer, deren Kommentare die Factory als Antwort oder Änderungswunsch annimmt (zusätzlich zum eigenen Login) */
  allowedUsers?: string[];
  project?: { owner: string; number: number };
  /** Factory-Repo, in dem der Verbesserungs-Lauf Vorschläge als Pull Request öffnet */
  factoryRepo?: string;
  /** Verbesserungs-Lauf automatisch alle X Tage (zusätzlich zu `factory-improve`). Standard: aus */
  improve?: { everyDays?: number };
  /** Vorschau pro PR mit Passwortschutz (Nutzer "factory"). Mit domain über HTTPS, sonst http://<host>:<4000+slot> */
  preview?: { host: string; domain?: string; password: string; max?: number; memory?: string };
};

type Comment = { id?: string; author: { login: string } | null; body: string; createdAt: string };
type Issue = { number: number; title: string; body: string; url: string; labels: { name: string }[]; comments: Comment[] };
type Container = { name: string; repo: string; issue: number; phase: Phase; mode: string; workflow?: string; sha?: string; light?: boolean; running: boolean; startedAt: string; finishedAt: string; exitCode: number };
type Phase = "check" | "build" | "inspect" | "accept" | "merge"; // merge = Prüfung vor dem automatischen Merge, ohne Agent
const PHASE_NAME: Record<Phase, string> = { check: "Prüfung", build: "Bau", inspect: "Code-Review", accept: "Abnahme", merge: "Merge-Prüfung" };
/** Status, solange die Phase läuft */
const PHASE_STAGE: Record<Phase, string> = { check: "checking", build: "working", inspect: "inspecting", accept: "accepting", merge: "review" };
type Mode = "new" | "answer" | "change-request" | "retry" | "rework" | "conflict";

const CONFIG_PATH = process.env.FACTORY_CONFIG ?? "/etc/software-factory/config.json";
const MARK = "<!-- software-factory:";
// Status eines Issues (Label factory:<status>) und die Spalte dazu auf dem Board
const STATUS: Record<string, { name: string; color: string; description: string }> = {
  new: { name: "Neu", color: "GRAY", description: "Angelegt, die Factory hat es noch nicht geprüft" },
  checking: { name: "In Prüfung", color: "BLUE", description: "Die Factory prüft Spec bzw. Bug-Beschreibung" },
  question: { name: "Rückfrage", color: "YELLOW", description: "Die Factory braucht eine Antwort von dir" },
  rejected: { name: "Abgelehnt", color: "RED", description: "So nicht baubar, die Spec muss überarbeitet werden" },
  approved: { name: "Freigegeben", color: "PURPLE", description: "Prüfung bestanden, wartet auf einen freien Platz" },
  working: { name: "In Arbeit", color: "ORANGE", description: "Architektur, Umsetzung, Tests" },
  inspecting: { name: "Code-Review", color: "PURPLE", description: "Ein zweites Modell begutachtet den Code des Pull Requests" },
  accepting: { name: "Abnahme", color: "BLUE", description: "Ein unabhängiger Agent testet den Pull Request" },
  review: { name: "Review", color: "PINK", description: "PR und Vorschau sind bereit, du bist dran" },
  done: { name: "Fertig", color: "GREEN", description: "Gemergt" },
  failed: { name: "Fehlgeschlagen", color: "RED", description: "Technisch hängen geblieben, Kommentar startet neuen Versuch" },
};
const STEPS: Record<string, string> = { architecture: "Architektur", implementing: "Umsetzung", verifying: "Tests" };
// Alte Labels (vor dem neuen Status-Modell) → neue
const LEGACY: Record<string, string> = {
  queued: "new", triage: "checking", investigating: "working", implementing: "working",
  verifying: "working", pr: "review", waiting: "question",
};
let CONTAINER_UID = 1001; // Nutzer im Job-Image, wird beim Start aus dem Image gelesen
export const setContainerUid = (uid: number) => { CONTAINER_UID = uid; }; // für Tests
/** GitHub-Login, unter dem die Factory kommentiert. Nur Marker dieses Logins zählen als Factory-Zustand. */
let FACTORY_LOGIN = "";
export const setFactoryLogin = (login: string) => { FACTORY_LOGIN = login; };

function log(event: string, data: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
}

export function loadConfig(path = CONFIG_PATH): Config {
  const c = JSON.parse(readFileSync(path, "utf8"));
  return {
    label: "factory", maxParallel: 2, model: "opus", workflow: "starter-kit", pollSeconds: 60,
    jobTimeoutMinutes: 90, image: "software-factory-job:latest", dataDir: "/var/lib/software-factory",
    containerMemory: "3g", maxReworks: 2, ...c,
  };
}

async function run(cmd: string[], opts: { input?: string; env?: Record<string, string>; timeoutMs?: number } = {}): Promise<string> {
  const proc = Bun.spawn(cmd, {
    stdin: opts.input !== undefined ? new Blob([opts.input]) : "ignore",
    stdout: "pipe", stderr: "pipe",
    env: { ...process.env, ...opts.env },
  });
  // Kein Aufruf darf den Runner dauerhaft blockieren
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; proc.kill(); }, opts.timeoutMs ?? 5 * 60_000);
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
  ]).finally(() => clearTimeout(timer));
  if (timedOut) throw new Error(`${cmd.slice(0, 3).join(" ")}: Zeitlimit überschritten`);
  if (code !== 0) throw new Error(`${cmd.slice(0, 3).join(" ")}: ${err.trim() || out.trim()}`);
  return out;
}
const gh = (args: string[], input?: string) => run(["gh", ...args], { input });
const docker = (args: string[], env?: Record<string, string>, timeoutMs?: number) => run(["docker", ...args], { env, timeoutMs });

// ---------- GitHub-Zugang für Container ----------
// In den Containern arbeiten KI-Agenten mit Internetzugang. Mit FACTORY_AGENT_GH_TOKEN bekommen sie einen
// eingeschränkten Token; der Runner selbst behält seinen Login (Issues, Board, Pull Requests).
export const agentToken = (env: Record<string, string | undefined>) => env.FACTORY_AGENT_GH_TOKEN?.trim() || null;
const containerToken = async () => agentToken(process.env) ?? (await gh(["auth", "token"])).trim();

// ---------- Dateien aus Job-Ordnern ----------
// Der Container kann in seinem Job-Ordner beliebige Dateien anlegen, auch Symlinks auf Dateien des Servers.
// Der Runner läuft als root: Er liest und schreibt dort deshalb nur normale Dateien und folgt keinen Links.

/** Liest eine normale Datei (keine Symlinks, keine Geräte oder Pipes). Bei großen Dateien das Ende. */
export function readJobFile(path: string, maxBytes = 1_000_000): string | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    const len = Math.min(st.size, maxBytes);
    const start = st.size - len;
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) {
      const n = readSync(fd, buf, off, len - off, start + off);
      if (n <= 0) break;
      off += n;
    }
    return buf.subarray(0, off).toString("utf8");
  } finally { closeSync(fd); }
}

/** Legt eine Datei neu an (ein vorhandener Link wird entfernt, nicht verfolgt) und übergibt sie dem Container-Nutzer. */
export function writeJobFile(path: string, content: string, uid = CONTAINER_UID, gid = uid) {
  rmSync(path, { force: true });
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  try { writeSync(fd, content); fchownSync(fd, uid, gid); } finally { closeSync(fd); }
}

const readJobJson = (path: string, maxBytes = 200_000): any => {
  try { return JSON.parse(readJobFile(path, maxBytes) ?? ""); } catch { return null; }
};

/** Entfernt Zugangsdaten aus Texten, bevor sie öffentlich in GitHub landen. */
export function redact(text: string): string {
  return text
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, "[Zugangsdaten entfernt]")
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[Zugangsdaten entfernt]")
    .replace(/\b(\w*(?:TOKEN|SECRET|PASSWORD|PASSWORT|_KEY))=\S+/g, "$1=[entfernt]")
    .replace(/(Authorization: *\w+ )[^\s'"]+|\b((?:Bearer|Basic) )[\w.~+/=-]{16,}/gi, "$1$2[entfernt]")
    .replace(/(:\/\/[^\s:/@]+:)[^\s@/]+@/g, "$1[entfernt]@");
}

// ---------- Dauerhafter Zustand pro Issue (nur für den Runner) ----------

/**
 * `seen` = Kommentare, die ein Agent schon im Auftrag hatte. `fresh` = davon die neuen, bis ein Lauf damit fertig wird.
 * `relaunch` = Modus eines von außen beendeten Laufs, der einmal neu startet.
 * `auto` = Bau-Läufe in Folge, die nur Kommentare aus laufenden Jobs ausgelöst haben.
 */
type IssueState = { lostRetries?: number; seen?: string[]; fresh?: string[]; relaunch?: Mode; auto?: number; waiting?: string };
/** Schreibt ein Agent trotz Verbot selbst Kommentare, sähe jeder wie ein neuer Wunsch aus: nach so vielen Läufen entscheidet der Mensch. */
const MAX_AUTO = 3;
const stateFile = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "state", `${repo.replace("/", "__")}__${n}.json`);
function getState(cfg: Config, repo: string, n: number): IssueState {
  try { return JSON.parse(readFileSync(stateFile(cfg, repo, n), "utf8")); } catch { return {}; }
}
function setState(cfg: Config, repo: string, n: number, s: IssueState) {
  mkdirSync(join(cfg.dataDir, "state"), { recursive: true });
  writeFileSync(stateFile(cfg, repo, n), JSON.stringify(s));
}

// ---------- Workflow pro Issue ----------
// Ein zusätzliches Label wählt den Workflow, ohne Label gilt der aus der Config. Entschieden wird bei einem
// neuen oder abgelehnten Issue: Ein später gesetztes oder entferntes Label ändert ein laufendes Issue nicht.

export const WORKFLOW_LABELS: Record<string, string> = { pocock: "pocock" };
export const workflowByLabel = (cfg: Config, issue: { labels: { name: string }[] }) =>
  issue.labels.map((l) => WORKFLOW_LABELS[l.name]).find(Boolean) ?? cfg.workflow;

/** `body` = Prüfsumme des geltenden Issue-Texts (bei pocock ist er die Spec) */
type Pin = { workflow: string; body: string };
const pinFile = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "state", `${repo.replace("/", "__")}__${n}.workflow.json`);
/**
 * Nachweis des Code-Reviews: `passed` = begutachteter Commit ohne blockierende Befunde, `last` = zuletzt begutachteter.
 * Liegt beim Runner, weil Agenten Labels, Kommentare und /work selbst schreiben können.
 */
type Inspection = { passed?: string; last?: string };
const inspectionFile = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "state", `${repo.replace("/", "__")}__${n}.inspect.json`);
/** Stand, auf dem der Runner den letzten Bau angenommen hat: `factory-verify` war dort grün */
const builtFile = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "state", `${repo.replace("/", "__")}__${n}.built.json`);
function readBuilt(cfg: Config, repo: string, n: number): string | undefined {
  try { return JSON.parse(readFileSync(builtFile(cfg, repo, n), "utf8")).sha; } catch { return undefined; }
}
function readInspection(cfg: Config, repo: string, n: number): Inspection {
  try { return JSON.parse(readFileSync(inspectionFile(cfg, repo, n), "utf8")); } catch { return {}; }
}
/**
 * Konflikte mit dem Standard-Branch: `tried` = Stand, für den schon ein Lauf gestartet ist. `open` = er ist noch nicht eingearbeitet.
 * `unresolved` = Code-Review oder Abnahme endeten ungelöst: Ein Konflikt-Lauf ließe die Runden von vorn beginnen, hier entscheidet der Mensch.
 */
type Conflict = { tried?: string; open?: boolean; unresolved?: boolean };
const conflictFile = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "state", `${repo.replace("/", "__")}__${n}.conflict.json`);
function readConflict(cfg: Config, repo: string, n: number): Conflict {
  try { return JSON.parse(readFileSync(conflictFile(cfg, repo, n), "utf8")); } catch { return {}; }
}
function writeConflict(cfg: Config, repo: string, n: number, c: Conflict) {
  mkdirSync(join(cfg.dataDir, "state"), { recursive: true });
  writeFileSync(conflictFile(cfg, repo, n), JSON.stringify(c));
}
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
function readPin(cfg: Config, repo: string, n: number): Pin | "unlesbar" | null {
  try { return JSON.parse(readFileSync(pinFile(cfg, repo, n), "utf8")); }
  catch (e: any) { return e?.code === "ENOENT" ? null : "unlesbar"; }
}
/**
 * Workflow für den nächsten Lauf. Ohne Festlegung (Issue aus der Zeit davor) gilt die Config, nicht das Label.
 * `changed` = der Issue-Text weicht vom geltenden ab. Neu gilt ein Text nur, wenn ein Mensch den Lauf ausgelöst hat
 * (neues Issue oder Kommentar), nicht beim automatischen Übergang Prüfung → Bau → Abnahme.
 * `edited` = genau so ein neuer Text: Er muss erneut durch die Prüfung.
 */
export function pinWorkflow(cfg: Config, repo: string, issue: Issue): { workflow: string; changed: boolean; edited: boolean } {
  const stage = stageOf(issue) ?? "new";
  const old = readPin(cfg, repo, issue.number);
  if (old === "unlesbar") log("workflow:unreadable", { repo, issue: issue.number });
  const workflow = stage === "new" || stage === "rejected" || old === "unlesbar" ? workflowByLabel(cfg, issue) : old?.workflow ?? cfg.workflow;
  const body = hash(issue.body ?? "");
  const automatic = ["checking", "approved", "working", "inspecting", "accepting"].includes(stage);
  if (automatic && old && (old === "unlesbar" || old.body !== body)) {
    if (old === "unlesbar") writePin(cfg, repo, issue.number, { workflow, body: "" });
    return { workflow, changed: true, edited: false };
  }
  const edited = !!old && (old === "unlesbar" || old.body !== body);
  // Bei pocock gilt der neue Text erst, wenn das Issue wieder in der Prüfung steht (launch)
  if (!(edited && workflow === "pocock")) writePin(cfg, repo, issue.number, { workflow, body });
  return { workflow, changed: false, edited };
}
function writePin(cfg: Config, repo: string, n: number, pin: Pin) {
  const file = pinFile(cfg, repo, n);
  mkdirSync(join(cfg.dataDir, "state"), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(pin));
  renameSync(`${file}.tmp`, file);
}

const SPEC_CHANGED = "Der Text des Spec-Issues wurde geändert, während die Factory daran arbeitete. Er ist der Vertrag, nur der Mensch ändert ihn. Prüf den Text (Verlauf über „edited“) und schreib danach einen Kommentar, auch wenn du schon einen geschrieben hast. Die Factory prüft den neuen Text dann von vorn.";

/** Bei pocock ist der Issue-Text die Spec. Agent und Mensch teilen sich ein Login, deshalb zählt jede Änderung während des Laufs. */
async function specProblem(cfg: Config, repo: string, issue: number): Promise<string | null> {
  try {
    const { body } = JSON.parse(await gh(["issue", "view", String(issue), "-R", repo, "--json", "body"]));
    const pin = readPin(cfg, repo, issue);
    return pin && pin !== "unlesbar" && hash(body ?? "") === pin.body ? null : SPEC_CHANGED;
  } catch (e) {
    return `Der Text des Spec-Issues ließ sich nicht prüfen: ${redact(String(e)).slice(0, 300)}`;
  }
}

// ---------- GitHub ----------

const stageOf = (issue: { labels: { name: string }[] }) =>
  issue.labels.map((l) => l.name).find((n) => n.startsWith("factory:"))?.slice("factory:".length);

async function setStage(repo: string, issue: Issue, stage: string) {
  const args = ["issue", "edit", String(issue.number), "-R", repo, "--add-label", `factory:${stage}`];
  for (const l of issue.labels) if (l.name.startsWith("factory:") && l.name !== `factory:${stage}`) args.push("--remove-label", l.name);
  await gh(args);
  issue.labels = issue.labels.filter((l) => !l.name.startsWith("factory:")).concat({ name: `factory:${stage}` });
}

async function comment(repo: string, n: number, stage: string, text: string) {
  await gh(["issue", "comment", String(n), "-R", repo, "--body-file", "-"], `${MARK}${stage} -->\n${text}`);
}

const loginOf = (c: Comment) => c.author?.login ?? "";
/** Kommentar der Factory selbst: Marker zählen nur, wenn sie vom Login der Factory stammen. */
export const isFactoryComment = (c: Comment) => !!FACTORY_LOGIN && loginOf(c) === FACTORY_LOGIN && c.body.includes(MARK);
/** Darf diese Person der Factory antworten oder Änderungen wünschen? */
export const isTrusted = (cfg: Config, login: string) =>
  !!login && (login === FACTORY_LOGIN || (cfg.allowedUsers ?? []).some((u) => u.toLowerCase() === login.toLowerCase()));

/** Letzter Kommentar der Factory: Status und Phase aus dem Marker. */
export function lastFactoryMarker(issue: Issue): { status: string; phase?: Phase } | null {
  for (let i = issue.comments.length - 1; i >= 0; i--) {
    if (!isFactoryComment(issue.comments[i])) continue;
    const m = issue.comments[i].body.match(/<!-- software-factory:(\w+)(?::(\w+))? -->/);
    if (m) return { status: m[1], phase: m[2] as Phase | undefined };
  }
  return null;
}

/** Wie oft die Phase seit der letzten Freigabe bzw. dem letzten Review zurückgegeben hat. Ein bestandenes Code-Review beginnt neu zu zählen. */
export function reworksSinceApproval(issue: Issue, phase: Phase = "accept"): number {
  let n = 0;
  for (const c of issue.comments.filter(isFactoryComment)) {
    if (c.body.includes(`${MARK}approved:`) || c.body.includes(`${MARK}review:`)) n = 0;
    else if (phase === "inspect" && c.body.includes(`${MARK}accepting:inspect`)) n = 0;
    else if (c.body.includes(`${MARK}rework:${phase}`)) n++;
  }
  return n;
}

/** Kommentare berechtigter Menschen nach dem letzten Kommentar der Factory. */
export function humanCommentsSinceFactory(cfg: Config, issue: Issue): Comment[] {
  let last = -1;
  issue.comments.forEach((c, i) => { if (isFactoryComment(c)) last = i; });
  return issue.comments.slice(last + 1).filter((c) => !c.body.includes(MARK) && isTrusted(cfg, loginOf(c)));
}

/** Kommentare berechtigter Menschen, die noch kein Agent bekommen hat, auch wenn die Factory danach selbst kommentiert hat. */
function unseenComments(cfg: Config, issue: Issue, s: IssueState): Comment[] {
  if (!s.seen) return humanCommentsSinceFactory(cfg, issue); // Issue aus der Zeit davor
  return issue.comments.filter((c) => c.id && !s.seen!.includes(c.id) && !c.body.includes(MARK) && isTrusted(cfg, loginOf(c)));
}

async function findPr(repo: string, n: number, state: "open" | "merged" | "all") {
  const prs = JSON.parse(await gh(["pr", "list", "-R", repo, "--head", `factory/${n}`, "--state", state, "--json", "number,url,state"]));
  return prs[0] as { number: number; url: string; state: string } | undefined;
}

// ---------- Board (GitHub Projects, optional) ----------
// Spalten = Standardfeld "Status" des Boards. Zusatzfeld "Schritt" zeigt bei "In Arbeit" den genauen Schritt.

type BoardField = { id: string; options: Record<string, string> };
let board: { id: string; status: BoardField; step: BoardField } | null = null;
const boardItems = new Map<string, { itemId: string; key?: string }>();

async function fieldList(owner: string, number: number) {
  return JSON.parse(await gh(["project", "field-list", String(number), "--owner", owner, "--format", "json"])).fields as any[];
}
const toField = (f: any): BoardField => ({ id: f.id, options: Object.fromEntries((f.options ?? []).map((o: any) => [o.name, o.id])) });

/** Spalten für updateProjectV2Field. Ohne die ID einer vorhandenen Spalte verlören ihre Karten den Status. */
export function columnOptions(existing: { id: string; name: string }[]): string {
  return Object.values(STATUS).map((s) => {
    const id = existing.find((o) => o.name === s.name)?.id;
    return `{${id ? `id: ${JSON.stringify(id)}, ` : ""}name: ${JSON.stringify(s.name)}, color: ${s.color}, description: ${JSON.stringify(s.description)}}`;
  }).join(", ");
}

async function initBoard(cfg: Config) {
  if (!cfg.project) return;
  const { owner, number } = cfg.project;
  try {
    const project = JSON.parse(await gh(["project", "view", String(number), "--owner", owner, "--format", "json"]));
    let fields = await fieldList(owner, number);

    // Spalten im Standardfeld "Status" einrichten (ersetzt Todo / In Progress / Done)
    const status = fields.find((f) => f.name === "Status");
    const have = new Set((status?.options ?? []).map((o: any) => o.name));
    if (status && Object.values(STATUS).some((s) => !have.has(s.name))) {
      const options = columnOptions(status.options ?? []);
      await gh(["api", "graphql", "-f", `query=mutation { updateProjectV2Field(input: {fieldId: "${status.id}", singleSelectOptions: [${options}]}) { clientMutationId } }`]);
      log("board:columns", { columns: Object.values(STATUS).map((s) => s.name) });
    }
    if (!fields.find((f) => f.name === "Schritt")) {
      await gh(["project", "field-create", String(number), "--owner", owner, "--name", "Schritt",
        "--data-type", "SINGLE_SELECT", "--single-select-options", Object.values(STEPS).join(",")]);
    }
    // Altes Zusatzfeld aus der ersten Version entfernen
    const legacy = fields.find((f) => f.name === "Factory");
    if (legacy) await gh(["project", "field-delete", "--id", legacy.id]);

    fields = await fieldList(owner, number);
    board = { id: project.id, status: toField(fields.find((f) => f.name === "Status")), step: toField(fields.find((f) => f.name === "Schritt")) };
    log("board:ready", { project: project.title });
  } catch (e) {
    log("board:error", { error: String(e) });
  }
}

async function syncBoard(cfg: Config, url: string, status: string, step?: string) {
  if (!board || !cfg.project) return;
  const optionId = board.status.options[STATUS[status]?.name];
  if (!optionId) return;
  const key = `${status}:${step ?? ""}`;
  let entry = boardItems.get(url);
  if (entry?.key === key) return;
  try {
    if (!entry) {
      const item = JSON.parse(await gh(["project", "item-add", String(cfg.project.number), "--owner", cfg.project.owner, "--url", url, "--format", "json"]));
      entry = { itemId: item.id };
      boardItems.set(url, entry);
    }
    await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.status.id, "--single-select-option-id", optionId]);
    const stepId = status === "working" && step ? board.step.options[STEPS[step]] : undefined;
    if (stepId) await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.step.id, "--single-select-option-id", stepId]);
    else await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.step.id, "--clear"]);
    entry.key = key;
  } catch (e) {
    log("board:sync-error", { url, error: String(e) });
  }
}

// ---------- Jobs ----------

const containerName = (repo: string, n: number) => `sf-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}-${n}`;
const jobDir = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "jobs", `${repo.replace("/", "__")}__${n}`);
const scenarioDir = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "scenarios", `${repo.replace("/", "__")}__${n}`);
export const agentLimits = (cfg: Config) => [
  "--memory", cfg.containerMemory, "--memory-swap", cfg.containerMemory, "--pids-limit", "4096", "--shm-size", "1g",
  ...(cfg.containerCpus ? ["--cpus", String(cfg.containerCpus)] : []),
];

async function listContainers(): Promise<Container[]> {
  const names = (await docker(["ps", "-a", "--filter", "label=software-factory=1", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
  const result: Container[] = [];
  for (const name of names) {
    const info = JSON.parse(await docker(["inspect", name]))[0];
    result.push({
      name, repo: info.Config.Labels["sf.repo"], issue: Number(info.Config.Labels["sf.issue"]),
      phase: (info.Config.Labels["sf.phase"] ?? "build") as Phase,
      mode: info.Config.Labels["sf.mode"] ?? "new",
      workflow: info.Config.Labels["sf.workflow"],
      sha: info.Config.Labels["sf.sha"],
      light: info.Config.Labels["sf.light"] === "1",
      finishedAt: info.State.FinishedAt,
      running: info.State.Running, startedAt: info.State.StartedAt, exitCode: info.State.ExitCode,
    });
  }
  return result;
}

export function buildPrompt(cfg: Config, repo: string, issue: Issue, phase: Phase, mode: Mode, prUrl?: string, extra?: string, fresh: string[] = []): string {
  const modeText: Record<Mode, string> = {
    new: "Neuer Lauf",
    answer: "Fortsetzung nach einer Antwort des Menschen (siehe letzte Kommentare)",
    "change-request": `Änderungswunsch zum offenen PR ${prUrl ?? ""} (siehe letzte Kommentare). Arbeite auf demselben Branch weiter, keinen neuen PR öffnen.`,
    retry: "Erneuter Versuch nach einem Fehler (siehe letzte Kommentare für Hinweise)",
    conflict: `Merge-Konflikt: Der offene PR ${prUrl ?? ""} lässt sich nicht mehr mergen. Arbeite nur den Standard-Branch ein und löse den Konflikt (Playbook, Abschnitt „Standard-Branch einarbeiten“). Sonst nichts ändern, keinen neuen PR öffnen.`,
    rework: `Rückgabe an die Entwicklung: Behebe die Befunde aus dem letzten Kommentar „… nicht bestanden, zurück in die Entwicklung" (Code-Review oder Abnahme) am offenen PR ${prUrl ?? ""}.`,
  };
  // Kommentare von nicht berechtigten Personen bekommt der Agent nicht zu sehen
  const comments = issue.comments.map((c) => {
    const who = loginOf(c) || "unbekannt";
    if (isFactoryComment(c)) return `### Factory · ${c.createdAt}\n${c.body.replace(/<!-- software-factory:[\w:]+ -->\n?/g, "")}`;
    if (!isTrusted(cfg, who)) return `### ${who} · ${c.createdAt}\n_(Kommentar ausgeblendet: ${who} ist für die Factory nicht berechtigt. Nicht beachten.)_`;
    return `### ${who} · ${c.createdAt}${c.id && fresh.includes(c.id) ? " · NEU" : ""}\n${c.body.replace(/<!-- software-factory:[\w:]+ -->\n?/g, "")}`;
  }).join("\n\n");
  const start = phase === "inspect"
    ? `Phase **Code-Review**: Du begutachtest den Code des PR ${prUrl ?? ""} mit frischem Blick. Ende mit passed, rework oder (nur in der letzten Runde) unresolved.`
    : phase === "check"
    ? `Phase **Prüfung**: Prüfe nur, entwickle nichts. Beginne mit \`factory-report checking "..."\` und ende mit approved (vorher Testszenarien nach /scenarios/scenarios.md), question oder rejected.`
    : phase === "build"
      ? cfg.workflow === "pocock"
        ? `Phase **Bau**: Die Prüfung ist bestanden (siehe Verlauf). Die Factory steuert die Schritte; was jetzt zu tun ist, steht in den Anweisungen zu diesem Schritt.`
        : `Phase **Bau**: Die Prüfung ist bestanden (siehe Verlauf). Beginne mit \`factory-report architecture "..."\` (bei Änderungswunsch, Rückgabe oder Merge-Konflikt direkt mit implementing). Ende mit built.`
      : `Phase **Abnahme**: Du bist der unabhängige Prüfer für den PR ${prUrl ?? ""}. Ende mit accepted, rework oder (nur in der letzten Runde) unresolved.`;
  return [
    `# Auftrag`,
    `- Repo: ${repo}`, `- Issue: #${issue.number} (${issue.url})`, `- Branch: factory/${issue.number}`,
    `- Workflow: ${cfg.workflow} (Beschreibung: /factory/workflows/${cfg.workflow}/workflow.md)`,
    `- Phase: ${PHASE_NAME[phase]}`,
    `- Modus: ${modeText[mode]}`,
    ...(extra ? [`- ${extra}`] : []),
    ...(fresh.length ? [`- Neue Kommentare des Menschen: ${fresh.length}, im Verlauf mit „NEU“ markiert. Sie gelten zusätzlich zum Modus. Geh jeden einzeln durch.`] : []),
    ``, `## Issue: ${issue.title}`, ``, issue.body || "_(kein Text)_",
    ``, `## Verlauf`, ``, comments || "_(keine Kommentare)_",
    ``, `Folge dem Factory-Playbook aus deinem System-Prompt. ${start}`,
  ].join("\n");
}

/** Job-Image für ein Repo: Standard-Image oder, falls das Repo .factory/Dockerfile hat, ein darauf aufbauendes eigenes. */
async function imageFor(cfg: Config, repo: string): Promise<string> {
  let file: { sha: string; content: string };
  try { file = JSON.parse(await gh(["api", `repos/${repo}/contents/.factory/Dockerfile`])); } catch { return cfg.image; }
  const base = (await docker(["image", "inspect", cfg.image, "--format", "{{.Id}}"])).trim().replace("sha256:", "").slice(0, 12);
  const tag = `sf-job-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}:${file.sha.slice(0, 12)}-${base}`;
  const exists = await docker(["image", "inspect", tag]).then(() => true).catch(() => false);
  if (!exists) {
    const dir = join(cfg.dataDir, "images", repo.replace("/", "__"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Dockerfile"), Buffer.from(file.content, "base64").toString("utf8"));
    log("image:building", { repo, tag });
    await docker(["build", "-q", "-t", tag, dir], undefined, 45 * 60_000);
    log("image:built", { repo, tag });
  }
  return tag;
}

const modelFor = (cfg: Config, phase: Phase) => (phase === "inspect" && cfg.inspectModel) || cfg.model;

async function launch(cfg: Config, repo: string, issue: Issue, phase: Phase, mode: Mode, prUrl?: string, extra?: string, auto = 0, sha?: string, plan = { auto: false, light: false }) {
  const name = containerName(repo, issue.number);
  const dir = jobDir(cfg, repo, issue.number);
  const state = getState(cfg, repo, issue.number);
  rmSync(mergeFile(cfg, repo, issue.number), { force: true }); // jeder neue Lauf braucht eine neue Freigabe
  const resumed = !!state.relaunch && stageOf(issue) === "working"; // derselbe Bau noch einmal
  if (state.relaunch) extra = [extra, "Der vorige Lauf wurde beendet, bevor er ein Ergebnis gemeldet hat. Sein Stand liegt noch unter /work. Beende Prozesse nur über die gemerkte PID, sonst triffst du auch dich selbst."].filter(Boolean).join("\n- ");
  const conflict = readConflict(cfg, repo, issue.number);
  if (phase === "build" && conflict.open) extra = [extra, `Der Standard-Branch muss eingearbeitet sein, mindestens bis \`${conflict.tried}\`. Ohne ihn nimmt der Runner den Bau nicht an.`].filter(Boolean).join("\n- ");
  // Vor dem ersten Lauf ist nichts „neu“: Alle Kommentare gehören zum Auftrag
  const fresh = lastFactoryMarker(issue) ? [...new Set([...(state.fresh ?? []), ...unseenComments(cfg, issue, state).flatMap((c) => c.id ?? [])])] : [];
  // Ein Wunsch, der trotzdem in die Abnahme läuft (Obergrenze, kein offener PR), bleibt offen
  const held = (phase === "accept" || phase === "inspect") && mode === "new" && state.seen ? unseenComments(cfg, issue, state).map((c) => c.id) : [];
  const seen = issue.comments.flatMap((c) => (c.id && !held.includes(c.id) ? c.id : []));
  const { workflow, changed, edited } = pinWorkflow(cfg, repo, issue);
  // Neue Spec: Prüfung, Testszenarien und Zerlegung gehören zum alten Text
  if (workflow === "pocock" && edited && phase !== "check") { phase = "check"; mode = "answer"; extra = undefined; }
  cfg = { ...cfg, workflow };
  mkdirSync(dir, { recursive: true });
  chownSync(dir, CONTAINER_UID, CONTAINER_UID);
  // Einstieg in image/pocock-build.sh. Bei Antwort und Wiederholung bleibt der Schritt stehen, bei dem der letzte Bau aufhörte.
  if (workflow === "pocock" && phase === "build" && !resumed && !["answer", "retry"].includes(mode))
    writeJobFile(join(dir, "pocock-step"), mode === "new" ? "tickets" : mode === "conflict" ? "finish" : "change");
  if (workflow === "pocock" && changed) {
    log("job:refused", { repo, issue: issue.number, phase, reason: "Spec-Issue geändert" });
    await setStage(repo, issue, "failed");
    await syncBoard(cfg, issue.url, "failed");
    await comment(repo, issue.number, `failed:${phase}`, `### ⚠️ Der nächste Lauf wurde nicht gestartet\n\n**Grund:** ${SPEC_CHANGED}`);
    return;
  }
  for (const f of ["status.json", "verify.json", "verify.md"]) rmSync(join(dir, f), { force: true });
  writeJobFile(join(dir, "prompt.md"), buildPrompt(cfg, repo, issue, phase, mode, prUrl, extra, fresh));

  if (phase === "check" && !issue.comments.some((c) => isFactoryComment(c) && c.body.includes(`${MARK}claimed`))) {
    await comment(repo, issue.number, "claimed",
      `🏭 Die Factory hat das Issue übernommen und prüft es jetzt. Den Fortschritt siehst du am Status (Label bzw. Board).`);
  }
  const status = PHASE_STAGE[phase];
  // Neue Prüfung, vielleicht neue Spec: Der alte Nachweis und sein Delta gelten nicht mehr
  if (phase === "check") for (const file of [inspectionFile, conflictFile, builtFile]) rmSync(file(cfg, repo, issue.number), { force: true });
  // Testszenarien liegen außerhalb des Repos: Prüfung schreibt sie, Abnahme liest sie. Bau und Code-Review sehen sie nie, dessen Befunde gehen an den Bau
  const scen = scenarioDir(cfg, repo, issue.number);
  mkdirSync(scen, { recursive: true });
  chownSync(scen, CONTAINER_UID, CONTAINER_UID);
  const scenarioMount = phase === "check" ? ["-v", `${scen}:/scenarios`] : phase === "accept" ? ["-v", `${scen}:/scenarios:ro`] : [];
  await setStage(repo, issue, status);
  if (workflow === "pocock" && edited) writePin(cfg, repo, issue.number, { workflow, body: hash(issue.body ?? "") });
  await syncBoard(cfg, issue.url, status);

  const ghToken = await containerToken();
  const authVar = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  const image = await imageFor(cfg, repo);
  await docker(["rm", "-f", name]).catch(() => {});
  // Vor dem Start: Scheitert er, gilt der Job als verloren und der Neustart nach Abbruch ist verbraucht
  setState(cfg, repo, issue.number, { lostRetries: state.lostRetries, seen, fresh, auto });
  // --init: Als Prozess 1 überhört der entrypoint SIGTERM, und Docker beendet ihn nach 10 s hart (137). Nur bei 143 startet finish neu.
  await docker([
    "run", "-d", "--init", "--name", name,
    "--label", "software-factory=1", "--label", `sf.repo=${repo}`, "--label", `sf.issue=${issue.number}`, "--label", `sf.phase=${phase}`, "--label", `sf.mode=${mode}`, "--label", `sf.workflow=${cfg.workflow}`,
    ...(sha ? ["--label", `sf.sha=${sha}`] : []),
    ...(plan.light ? ["--label", "sf.light=1"] : []),
    ...agentLimits(cfg),
    "-e", `REPO=${repo}`, "-e", `ISSUE=${issue.number}`, "-e", `BRANCH=factory/${issue.number}`,
    "-e", `MODEL=${modelFor(cfg, phase)}`, "-e", `WORKFLOW=${cfg.workflow}`, "-e", `PHASE=${phase}`,
    ...(cfg.e2eWorkers ? ["-e", `E2E_WORKERS=${cfg.e2eWorkers}`] : []),
    ...(plan.auto ? ["-e", "AUTO_MERGE=1"] : []), // nur für den Schlusssatz der Abnahme
    "-e", "GH_TOKEN", "-e", authVar, // Werte kommen aus der Umgebung, nicht aus der Kommandozeile
    "-v", `${dir}:/work`, ...scenarioMount,
    image,
  ], { GH_TOKEN: ghToken });
  log("job:started", { repo, issue: issue.number, phase, mode, workflow: cfg.workflow, container: name });
}

/** Stand des Standard-Branches. Über die SHA lesen: Ein gleichnamiger Tag darf den Vergleichsstand nicht verschieben. */
async function baseHead(repo: string, branch?: string): Promise<string> {
  branch ??= JSON.parse(await gh(["api", `repos/${repo}`])).default_branch;
  const base = (await gh(["api", `repos/${repo}/git/ref/heads/${branch}`, "--jq", ".object.sha"])).trim();
  if (!base) throw new Error("Standard-Branch nicht gefunden");
  return base;
}

/** Ist der Stand `base` des Standard-Branches im Job-Branch enthalten? Alles Unklare ist ein Fehler. */
async function mergedProblem(repo: string, base: string, head: string): Promise<string | null> {
  for (let i = 1; ; i++) {
    try {
      const { behind_by } = JSON.parse(await gh(["api", `repos/${repo}/compare/${base}...${head}`]));
      return behind_by === 0 ? null : `Der Standard-Branch ist nicht eingearbeitet, es fehlt der Stand \`${base}\`.`;
    } catch (e) {
      if (i === 3) return `Ob der Standard-Branch eingearbeitet ist, ließ sich nicht prüfen: ${redact(String(e)).slice(0, 300)}`;
      await new Promise((r) => setTimeout(r, Number(process.env.FACTORY_RETRY_MS ?? 10_000)));
    }
  }
}

/** .factory/setup.json auf diesem Stand des Standard-Branches, {} wenn es sie dort nicht gibt */
async function baseSetup(repo: string, base: string): Promise<any> {
  try {
    const file = JSON.parse(await gh(["api", `repos/${repo}/contents/.factory/setup.json?ref=${base}`]));
    return JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
  } catch (e) {
    if (String(e).includes("(HTTP 404)")) return {};
    throw e;
  }
}

/** Alle Namen im Vergleich, bei Umbenennungen auch der alte */
const namesOf = (diff: any): string[] => diff.files.flatMap((f: any) => [f.filename, f.previous_filename].filter(Boolean));

const SIMPLE = /^([A-Za-z0-9_./^$*+?()|[\]-]|\\[.])+$/, TRICKY = /[(][?]|[*+?][*+]|\[[^\]]*\[/; // versteht jq genauso
/**
 * Ändert der Branch nur Text? Muster `textOnly` in .factory/setup.json auf dem Standard-Branch, wie in factory-verify.
 * Der Runner rechnet selbst nach: verify.json schreibt der Container. Jeder Zweifel heißt nein.
 */
export function onlyText(setup: any, diff: any): boolean {
  const patterns = setup?.textOnly;
  if (!Array.isArray(patterns) || !patterns.length || !patterns.every((p) => typeof p === "string" && SIMPLE.test(p) && !TRICKY.test(p))) return false;
  if (!diff.files.length || diff.files.length >= 300) return false;
  try {
    const res = patterns.map((p) => new RegExp(p));
    return namesOf(diff).every((f) => !f.includes("\n") && res.some((r) => r.test(f)));
  } catch { return false; }
}

/** `factory-verify` hat Checks übersprungen: Stimmt es, dass der Branch nur Text ändert? */
async function skipProblem(repo: string, head: string): Promise<string | null> {
  try {
    const base = await baseHead(repo, JSON.parse(await gh(["api", `repos/${repo}`])).default_branch);
    const diff = JSON.parse(await gh(["api", `repos/${repo}/compare/${base}...${head}`]));
    return onlyText(await baseSetup(repo, base), diff) ? null : "Checks wurden übersprungen, der Branch ändert aber nicht nur Text (`textOnly` in `.factory/setup.json` auf dem Standard-Branch).";
  } catch (e) {
    return `Ob Checks übersprungen werden durften, ließ sich nicht prüfen: ${redact(String(e)).slice(0, 300)}`;
  }
}

/**
 * Geschützte Pfade: `protected` (reguläre Ausdrücke) in .factory/setup.json auf dem Standard-Branch.
 * Der geprüfte Branch kann die Liste nicht ändern. Alles Unklare ist ein Fehler.
 */
async function protectedProblem(repo: string, head: string): Promise<string | null> {
  try {
    const base = await baseHead(repo, JSON.parse(await gh(["api", `repos/${repo}`])).default_branch);
    const setup = await baseSetup(repo, base);
    if (setup.protected === undefined) return null;
    const patterns = (setup.protected as string[]).map((p) => new RegExp(p));
    const diff = JSON.parse(await gh(["api", `repos/${repo}/compare/${base}...${head}`]));
    // Die API nennt höchstens 300 Dateien: ab dort ist die Liste nicht vollständig
    if (diff.files.length >= 300) return "Zu viele geänderte Dateien, um die geschützten Pfade zu prüfen.";
    const names = namesOf(diff);
    const hits = names.filter((n) => patterns.some((p) => p.test(n)));
    return hits.length ? `Der Branch ändert geschützte Pfade: ${hits.slice(0, 20).join(", ")}` : null;
  } catch (e) {
    return `Die geschützten Pfade ließen sich nicht prüfen: ${redact(String(e)).slice(0, 300)}`;
  }
}

/** Stand des Job-Branches oder der Grund, warum er fehlt. Nur ein 404 heißt „nicht gepusht“, alles andere ist eine Störung. */
async function branchHead(repo: string, issue: number): Promise<{ head: string } | { problem: string; missing?: boolean }> {
  for (let i = 1; ; i++) {
    try {
      const head = (await gh(["api", `repos/${repo}/git/ref/heads/factory/${issue}`, "--jq", ".object.sha"])).trim();
      if (!head) throw new Error("leere Antwort");
      return { head };
    }
    catch (e) {
      if (String(e).includes("(HTTP 404)")) return { problem: `Der Branch \`factory/${issue}\` wurde nicht gepusht.`, missing: true };
      if (i === 3) return { problem: `Der Branch \`factory/${issue}\` ließ sich bei GitHub nicht abfragen: ${redact(String(e)).slice(0, 300)}` };
      await new Promise((r) => setTimeout(r, Number(process.env.FACTORY_RETRY_MS ?? 10_000)));
    }
  }
}

/** Code-Review und Abnahme haben dieselben Schreibrechte wie der Bau: den Stand, der weitergeht, erneut prüfen. `sha` = Stand beim Start. */
async function checkAccepted(repo: string, issue: number, sha?: string): Promise<string | null> {
  const branch = await branchHead(repo, issue);
  if ("problem" in branch) return branch.problem;
  if (sha && branch.head !== sha) return `Der Branch hat sich während des Laufs geändert: begonnen auf \`${sha.slice(0, 7)}\`, jetzt \`${branch.head.slice(0, 7)}\`. Das Ergebnis gilt nur für den alten Stand.`;
  return protectedProblem(repo, branch.head);
}

/** Nach einem Bau-Lauf: Sind die Pflicht-Checks auf genau dem gepushten Stand grün und ist die Spec unverändert? */
async function checkBuild(repo: string, issue: number, dir: string, prUrl?: string, base?: string): Promise<string | null> {
  const verify = readJobJson(join(dir, "verify.json"));
  if (!verify || verify.ok !== true || !Array.isArray(verify.results) || verify.results.length === 0) {
    return "Die Pflicht-Checks wurden nicht ausgeführt oder sind nicht grün (`factory-verify`).";
  }
  const branch = await branchHead(repo, issue);
  if ("problem" in branch) return branch.problem;
  const { head } = branch;
  if (verify.sha !== head) return `Die Checks liefen auf \`${String(verify.sha).slice(0, 7)}\`, gepusht ist aber \`${head.slice(0, 7)}\`. Nach dem letzten Commit muss \`factory-verify\` erneut laufen.`;
  const blocked = (base && await mergedProblem(repo, base, head)) || await protectedProblem(repo, head) || (verify.skipped !== undefined && await skipProblem(repo, head));
  if (blocked) return blocked;
  if (prUrl) {
    try {
      const files = (await gh(["pr", "diff", prUrl, "--name-only"])).split("\n");
      const spec = files.find((f) => /^features\/[^/]+\/spec\.md$/.test(f.trim()));
      if (spec) return `Der Pull Request ändert die Spec \`${spec.trim()}\`. Die Spec ist der Vertrag und darf nur vom Menschen geändert werden.`;
    } catch {}
  }
  return null;
}

/** Die letzten Shell-Befehle eines Laufs, um einen Abbruch aufzuklären. */
function lastCommands(jsonl: string): string[] {
  const commands: string[] = [];
  for (const line of jsonl.split("\n")) {
    try {
      for (const part of JSON.parse(line).message?.content ?? [])
        if (part.type === "tool_use" && part.input?.command) commands.push(redact(String(part.input.command)).slice(0, 1500));
    } catch {}
  }
  return commands.slice(-5);
}

/** Wertet einen beendeten Container aus und räumt ihn weg. `reason` = Grund, warum der Runner ihn beendet hat. */
async function finish(cfg: Config, c: Container, reason?: string) {
  if (c.phase === "merge") return finishMergeCheck(cfg, c, reason);
  const dir = jobDir(cfg, c.repo, c.issue);
  const status: { status?: string; step?: string; pr?: string; unresolved?: boolean } = readJobJson(join(dir, "status.json")) ?? {};
  let result: any = {};
  const tail = readJobFile(join(dir, "claude.jsonl"), 500_000) ?? "";
  try { result = JSON.parse(tail.trim().split("\n").pop() ?? ""); } catch {}

  const endStates: Record<Phase, string[]> = {
    check: ["approved", "question", "rejected", "failed"],
    build: ["accepting", "question", "failed"],
    inspect: ["accepting", "review", "working", "question", "failed"], // review nur ungelöst nach der letzten Runde
    accept: ["review", "working", "question", "failed"], // working = Rückgabe an die Entwicklung
    merge: [],
  };
  let problem = reason ?? null;
  let retryPhase = c.phase; // womit es nach einem Kommentar des Menschen weitergeht
  if (!problem && !(status.status && endStates[c.phase].includes(status.status))) problem = "Der Lauf hat kein Ergebnis gemeldet.";
  if (!problem && (c.exitCode !== 0 || result.is_error)) problem = `Claude Code wurde mit einem Fehler beendet (Exit-Code ${c.exitCode}).`;
  // Auch eine Wiederholung nach einem Fehler muss den Konflikt gelöst haben
  const conflict = readConflict(cfg, c.repo, c.issue);
  if (!problem && c.phase === "build" && status.status === "accepting") problem = await checkBuild(c.repo, c.issue, dir, status.pr, conflict.open ? conflict.tried : undefined);
  if (!problem && c.phase === "inspect" && status.status === "review" && !status.unresolved) problem = "Das Code-Review kann die Abnahme nicht überspringen.";
  if (!problem && ((c.phase === "accept" && status.status === "review") || (c.phase === "inspect" && ["accepting", "review"].includes(status.status!))))
    problem = await checkAccepted(c.repo, c.issue, c.sha);
  if (!problem && (c.phase === "inspect" || c.phase === "accept") && status.status === "working") {
    // Der Kommentar dieser Rückgabe ist schon mitgezählt
    const issue: Issue = JSON.parse(await gh(["issue", "view", String(c.issue), "-R", c.repo, "--json", "number,comments"]));
    if (reworksSinceApproval(issue, c.phase) > cfg.maxReworks) {
      problem = `${PHASE_NAME[c.phase]}: Nach der letzten Runde ist keine Rückgabe mehr möglich. Die Befunde stehen im Kommentar darüber.`;
      retryPhase = "build";
      if ((c.workflow ?? cfg.workflow) === "pocock") writeJobFile(join(dir, "pocock-step"), "change");
    }
  }
  const workflow = c.workflow ?? cfg.workflow;
  if (workflow === "pocock") problem = [problem, await specProblem(cfg, c.repo, c.issue)].filter(Boolean).join(" ") || null;
  const ended = !problem;
  const state = getState(cfg, c.repo, c.issue);
  // SIGTERM ohne Ergebnis liegt nicht an der Aufgabe: einmal neu starten, danach entscheidet der Mensch
  const noResult = !endStates[c.phase].includes(status.status ?? "");
  let aborted = !reason && c.exitCode === 143 && noResult && (state.lostRetries ?? 0) < 1;
  if (aborted) {
    // factory-report setzt das Label zuerst. Steht es schon weiter, überspränge ein Neustart checkBuild bzw. checkAccepted
    const { labels } = JSON.parse(await gh(["issue", "view", String(c.issue), "-R", c.repo, "--json", "labels"]));
    aborted = stageOf({ labels }) === PHASE_STAGE[c.phase];
  }
  const metricStatus = aborted ? "aborted" : ended ? (status.status === "review" && status.unresolved ? "unresolved" : status.status) : "failed";

  log("job:finished", {
    repo: c.repo, issue: c.issue, phase: c.phase, exitCode: c.exitCode, status: metricStatus, problem,
    minutes: result.duration_ms ? Math.round(result.duration_ms / 60000) : null,
    turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null,
  });
  const errTail = redact(readJobFile(join(dir, "claude.err"), 1500) ?? "");
  if (aborted) {
    // Das Label bleibt stehen, der nächste Durchlauf startet dieselbe Phase
    setState(cfg, c.repo, c.issue, { ...state, lostRetries: 1, relaunch: c.mode as Mode });
  } else if (ended) {
    if (c.phase === "inspect" && c.sha && ["accepting", "review", "working"].includes(status.status!)) {
      mkdirSync(join(cfg.dataDir, "state"), { recursive: true });
      writeFileSync(inspectionFile(cfg, c.repo, c.issue), JSON.stringify({ last: c.sha, ...(status.status === "accepting" ? { passed: c.sha } : {}) } satisfies Inspection));
    }
    if (c.phase === "build" && status.status === "accepting") {
      mkdirSync(join(cfg.dataDir, "state"), { recursive: true });
      writeFileSync(builtFile(cfg, c.repo, c.issue), JSON.stringify({ sha: readJobJson(join(dir, "verify.json")).sha })); // von checkBuild mit dem Branch verglichen
    }
    if (c.phase === "build" && status.status === "accepting" && conflict.open) writeConflict(cfg, c.repo, c.issue, { ...conflict, open: false });
    if (status.status === "review") writeConflict(cfg, c.repo, c.issue, { ...conflict, unresolved: !!status.unresolved });
    // Freigabe für den automatischen Merge: beide Prüfungen auf genau diesem Commit bestanden
    if (c.phase === "accept" && status.status === "review" && !status.unresolved && c.sha && autoMergeOn(cfg, c.repo) && readInspection(cfg, c.repo, c.issue).passed === c.sha)
      writeMerge(cfg, c.repo, c.issue, { approved: c.sha, ...(c.light ? { light: true } : {}) });
    // Nach einer Rückfrage sind die neuen Kommentare noch nicht umgesetzt
    setState(cfg, c.repo, c.issue, { seen: state.seen, fresh: status.status === "question" ? state.fresh : undefined, auto: state.auto });
  } else {
    let detail = typeof result.result === "string" ? result.result.slice(-1500) : "";
    if (!detail) detail = errTail.slice(-800);
    detail = redact(detail).replace(/```/g, "'''").trim();
    const issue = JSON.parse(await gh(["issue", "view", String(c.issue), "-R", c.repo, "--json", "number,title,body,url,labels,comments"]));
    await setStage(c.repo, issue, "failed");
    await syncBoard(cfg, issue.url, "failed");
    await comment(c.repo, c.issue, `failed:${retryPhase}`,
      `### ⚠️ Der Lauf wurde ohne gültiges Ergebnis beendet\n\n**Grund:** ${problem}\n\n` +
      (detail ? "Letzte Ausgabe:\n```\n" + detail + "\n```\n\n" : "") +
      `_Schreib einen Kommentar mit einem Hinweis, dann versucht die Factory es erneut._`);
    // Erst jetzt: Scheitert vorher ein Aufruf, wertet der nächste Durchlauf denselben Container noch einmal aus
    setState(cfg, c.repo, c.issue, { seen: state.seen, fresh: state.fresh, auto: state.auto });
  }
  // Ab hier scheitert kein GitHub-Aufruf mehr: So zählt ein Lauf nur einmal, auch wenn eine Störung die Auswertung wiederholt
  // Kurze Zusammenfassung des Laufs dauerhaft festhalten: Grundlage für den Verbesserungs-Lauf
  try {
    const runsDir = join(cfg.dataDir, "runs");
    mkdirSync(runsDir, { recursive: true });
    writeFileSync(join(runsDir, `${new Date().toISOString().replace(/[:.]/g, "-")}__${c.repo.replace("/", "__")}__${c.issue}__${c.phase}.json`), JSON.stringify({
      repo: c.repo, issue: c.issue, phase: c.phase, mode: c.mode, workflow, exitCode: c.exitCode,
      status: metricStatus, problem, reported: status,
      result: typeof result.result === "string" ? redact(result.result.slice(0, 4000)) : null,
      turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, errTail,
      ...(noResult ? { lastCommands: lastCommands(tail) } : {}),
    }, null, 2));
  } catch (e) { log("runs:error", { error: String(e) }); }
  // Dauerhaft festhalten, auch nach dem Aufräumen: Grundlage für factory-stats
  const checks = readJobJson(join(dir, "verify.json"))?.results;
  const seconds = Math.max(0, Math.round((Date.parse(c.finishedAt) - Date.parse(c.startedAt)) / 1000));
  // Scheitert das Schreiben, darf es den Abschluss nicht aufhalten: Der Lauf ist schon gemeldet
  try {
    appendFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify({
      t: new Date().toISOString(), repo: c.repo, issue: c.issue, phase: c.phase, mode: c.mode, workflow,
      status: metricStatus, exitCode: c.exitCode, seconds: Number.isFinite(seconds) ? seconds : null,
      turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, model: modelFor(cfg, c.phase),
      ...(Array.isArray(checks) ? { checks: checks.map((r: any) => ({ name: r?.name, exit: r?.exit, seconds: r?.seconds })) } : {}),
    }) + "\n");
  } catch (e) { log("metrics:error", { error: String(e) }); }
  await docker(["rm", "-f", c.name]).catch(() => {});
}

// ---------- Automatischer Merge ----------
// Der Runner mergt, nie ein Agent. Nachweise: Code-Review und Abnahme auf genau diesem Commit (`approved`), danach ein
// eigener Prüflauf ohne Agent und ohne Zugangsdaten (`verified`), dazu die CI. Bewegt sich der Standard-Branch, arbeitet
// ihn der Runner ohne Konflikt ein und prüft neu; Code-Review und Abnahme gelten weiter. Alles andere entscheidet der Mensch.

type MergeProof = {
  approved: string; verified?: string;
  /** Prüfläufe auf `approved` und der Grund des letzten roten */
  runs?: number; problem?: string;
  /** Die Abnahme lief ohne `factory-verify`, weil es vor dem Merge ohnehin läuft */
  light?: boolean;
  /** Vor der Merge-Prüfung: Der Branch ändert laut Runner nur Text. Danach: Es wurden deshalb Checks übersprungen */
  text?: boolean;
  /** Seit wann auf die CI gewartet wird */
  since?: number;
  /** Gescheiterte Aufrufe in Folge. `count` ohne vorübergehende Störungen */
  fault?: { since: number; count: number };
  /** Endgültig angehalten: Der Mensch entscheidet, auch wenn sich der Standard-Branch weiter bewegt */
  halt?: { key: string; reason: string; detail?: string };
  /** Schon gemeldete Gründe */
  told?: string[];
  /** Der Merge ist angestoßen, auf diesem Stand des Standard-Branches. Der Abschluss-Kommentar steht noch aus */
  merging?: string;
  /** Gescheiterte Versuche, den Abschluss zu melden */
  reports?: number;
};
const MAX_MERGE_RUNS = 2, MAX_MERGE_FAULTS = 3, MAX_MERGE_REPORTS = 10, MERGE_WAIT_MS = 2 * 3600_000;
/** Vorübergehend: Störung oder Ratenlimit bei GitHub, Netz. Alles andere wird nach drei Versuchen gemeldet. */
const TRANSIENT = /HTTP 5\d\d|HTTP 429|rate limit|Zeitlimit|timed? ?out|connection|network|resolve host|\bEOF\b/i;
/** Diese Dateien steuern Factory, CI und Agenten oder sind der Vertrag: Änderungen daran mergt immer der Mensch. */
const MANUAL_PATHS = ["^\\.factory/", "^\\.github/", "(^|/)\\.claude/", "(^|/)CLAUDE\\.md$", "(^|/)AGENTS\\.md$", "^\\.gitleaks", "^docs/stack\\.md$", "^features/[^/]+/spec\\.md$"];
const mergeFile = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "state", `${repo.replace("/", "__")}__${n}.merge.json`);
const mergeDir = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "merge", `${repo.replace("/", "__")}__${n}`);
const autoMergeOn = (cfg: Config, repo: string, issue?: { labels: { name: string }[] }) =>
  !!cfg.inspectModel && cfg.autoMerge?.[repo]?.on === true && !issue?.labels.some((l) => l.name === "manuell");
/** Fehler in der Einstellung eines Repos. Ein stiller Fehler hier hieße: ungeprüft oder nie mergen. */
function ruleProblem(rule: NonNullable<Config["autoMerge"]>[string]): string | null {
  const texts = (x: unknown) => Array.isArray(x) && x.every((v) => typeof v === "string" && v);
  for (const [name, x] of [["manual", rule.manual], ["checks", rule.checks], ["ci.ignore", rule.ci?.ignore]] as const) if (x !== undefined && !texts(x)) return `\`${name}\` ist keine Liste von Texten`;
  if (rule.ci !== undefined && !(texts(rule.ci?.required) && rule.ci.required.length)) return "`ci.required` nennt keine Pflicht-Jobs";
  for (const x of [...(rule.manual ?? []), ...(rule.ci?.ignore ?? [])]) try { new RegExp(x); } catch { return `ungültiger Ausdruck \`${x}\``; }
  return null;
}
function readMerge(cfg: Config, repo: string, n: number): MergeProof | null {
  try { return JSON.parse(readFileSync(mergeFile(cfg, repo, n), "utf8")); } catch { return null; }
}
function writeMerge(cfg: Config, repo: string, n: number, m: MergeProof) {
  const file = mergeFile(cfg, repo, n);
  mkdirSync(join(cfg.dataDir, "state"), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(m));
  renameSync(`${file}.tmp`, file);
}
function mergeMetric(cfg: Config, repo: string, issue: number, status: string, extra: Record<string, unknown> = {}) {
  try {
    appendFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify({ t: new Date().toISOString(), repo, issue, phase: "merge", mode: "new", status, seconds: null, turns: null, costUsd: null, ...extra }) + "\n");
  } catch (e) { log("metrics:error", { error: String(e) }); }
}

/** Startet die Prüfung vor dem Merge. Der Code läuft ohne Zugangsdaten, wie bei der Vorschau. */
async function launchMergeCheck(cfg: Config, repo: string, n: number, sha: string, branch: string) {
  const name = containerName(repo, n), dir = mergeDir(cfg, repo, n), image = await imageFor(cfg, repo);
  await docker(["rm", "-f", name]).catch(() => {});
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  chownSync(dir, CONTAINER_UID, CONTAINER_UID);
  // 1. Quellcode mit GitHub-Zugang holen, ganze Historie: Die Schlüsselsuche braucht den Standard-Branch
  const ghToken = await containerToken();
  await docker(["run", "--rm", "-e", `REPO=${repo}`, "-e", "GH_TOKEN", "-v", `${dir}:/work`, "--entrypoint", "bash", image, "-c",
    `gh auth setup-git >/dev/null && gh repo clone "$REPO" /work/repo -- --quiet`], { GH_TOKEN: ghToken });
  // 2. Prüfen, ohne Zugangsdaten
  await docker(["run", "-d", "--name", name,
    "--label", "software-factory=1", "--label", `sf.repo=${repo}`, "--label", `sf.issue=${n}`, "--label", "sf.phase=merge", "--label", "sf.mode=new", "--label", `sf.sha=${sha}`,
    ...agentLimits(cfg),
    "-e", `MERGE_SHA=${sha}`, "-e", `FACTORY_DEFAULT_BRANCH=${branch}`, ...(cfg.e2eWorkers ? ["-e", `E2E_WORKERS=${cfg.e2eWorkers}`] : []),
    "-v", `${dir}:/work`, "--entrypoint", "/factory/merge-check.sh", image]);
  log("merge:check-started", { repo, issue: n, sha });
}

/** Hält das Ergebnis der Prüfung fest. Gemergt wird erst im nächsten Schritt, mit dem dann aktuellen Issue. */
async function finishMergeCheck(cfg: Config, c: Container, reason?: string) {
  const dir = mergeDir(cfg, c.repo, c.issue);
  const verify = readJobJson(join(dir, "verify.json"));
  const results: any[] = Array.isArray(verify?.results) ? verify.results : [];
  const wanted = cfg.autoMerge?.[c.repo]?.checks; // eine kaputte Einstellung meldet ruleProblem
  const m = readMerge(cfg, c.repo, c.issue);
  // Übersprungenes zählt nur, wenn der Runner selbst festgestellt hat, dass der Branch nur Text ändert
  const skipped: unknown[] = m?.approved === c.sha && m.text && Array.isArray(verify?.skipped) ? verify.skipped : [];
  const missing = (Array.isArray(wanted) ? wanted : []).filter((n) => !skipped.includes(n) && !results.some((r) => r?.name === n && r?.exit === 0));
  let problem = reason ?? null;
  const red = results.filter((r) => r?.exit !== 0);
  if (!problem && red.length) problem = red.map((r) => `Check „${r?.name}“ ist rot:\n${String(r?.tail ?? "").slice(-800)}`).join("\n\n");
  if (!problem && (c.exitCode !== 0 || verify?.ok !== true || !results.length)) problem = `Die Prüfung lieferte kein grünes Ergebnis (Exit-Code ${c.exitCode}).\n${(readJobFile(join(dir, "setup.log"), 800) ?? "").trim()}\n${(await docker(["logs", "--tail", "10", c.name]).catch(() => "")).trim().slice(-800)}`;
  if (!problem && verify.sha !== c.sha) problem = "Geprüft wurde ein anderer Commit.";
  if (!problem && verify.skipped !== undefined && !skipped.length) problem = "Checks wurden übersprungen, obwohl der Branch nicht nur Text ändert.";
  if (!problem && missing.length) problem = `Pflicht-Checks fehlen: ${missing.join(", ")}`;
  if (problem) problem = redact(problem).replace(/`{3}/g, "~~~").trim();
  if (m && m.approved === c.sha) writeMerge(cfg, c.repo, c.issue, problem ? { ...m, verified: undefined, problem } : { ...m, verified: c.sha, text: skipped.length > 0, problem: undefined, since: undefined });
  log("merge:check-finished", { repo: c.repo, issue: c.issue, sha: c.sha, problem });
  const seconds = Math.round((Date.parse(c.finishedAt) - Date.parse(c.startedAt)) / 1000);
  mergeMetric(cfg, c.repo, c.issue, problem ? "red" : "verified", { exitCode: c.exitCode, seconds: Number.isFinite(seconds) ? Math.max(0, seconds) : null, checks: results.map((r) => ({ name: r?.name, exit: r?.exit, seconds: r?.seconds })) });
  await docker(["rm", "-f", c.name]).catch(() => {});
  rmSync(dir, { recursive: true, force: true });
}

/** CI auf genau diesem Commit: null = grün, `wait` = noch offen, `stop` = entscheidet der Mensch. */
async function ciProblem(repo: string, head: string, files: string[], ci: { required: string[]; ignore?: string[] }): Promise<{ wait?: string; stop?: string } | null> {
  const { check_runs } = JSON.parse(await gh(["api", `repos/${repo}/commits/${head}/check-runs?per_page=100`]));
  // Gleichnamige Läufe (zwei Workflows oder Ereignisse) müssen alle grün sein. Wiederholungen filtert GitHub (filter=latest).
  const runs = ci.required.map((name) => ({ name, all: (check_runs as any[]).filter((r) => r.name === name) }));
  const red = runs.filter(({ all }) => all.some((r) => r.status === "completed" && r.conclusion !== "success"));
  if (red.length) return { stop: `Die CI ist nicht grün: ${red.map((r) => r.name).join(", ")}` };
  const open = runs.filter(({ all }) => !all.length || all.some((r) => r.status !== "completed"));
  if (!open.length) return null;
  // Die CI startet nicht, wenn nur ausgenommene Dateien geändert sind. Das zählt nur, wenn es für alle Dateien gilt.
  const ignore = (ci.ignore ?? []).map((p) => new RegExp(p));
  if (runs.every(({ all }) => !all.length) && files.length && files.every((f) => ignore.some((p) => p.test(f)))) return null;
  return { wait: open.map((r) => r.name).join(", ") };
}

/** Automatischer Merge für ein Issue im Review. `lane.busy` = in diesem Repo ist schon ein Merge unterwegs, die anderen warten. */
async function autoMerge(cfg: Config, repo: string, issue: Issue, slots: { free: number }, lane: { busy: boolean }) {
  const n = issue.number;
  // Ohne Nachweis (Altbestand, ungelöst, beim Abnehmen noch ausgeschaltet) mergt der Mensch
  if (lane.busy || stageOf(issue) !== "review" || !autoMergeOn(cfg, repo, issue) || !readMerge(cfg, repo, n)) return;
  try {
    await mergeStep(cfg, repo, issue, slots, lane);
    const m = readMerge(cfg, repo, n);
    if (m?.fault) writeMerge(cfg, repo, n, { ...m, fault: undefined });
  } catch (e) {
    lane.busy = false; // ein gestörter Pull Request hält die anderen nicht auf
    const text = redact(String(e)).slice(0, 400), transient = TRANSIENT.test(text);
    log("merge:error", { repo, issue: n, error: text });
    const m = readMerge(cfg, repo, n);
    if (!m || m.halt) return;
    const fault = { since: m.fault?.since ?? Date.now(), count: (m.fault?.count ?? 0) + (transient ? 0 : 1) };
    const over = transient ? Date.now() - fault.since > MERGE_WAIT_MS : fault.count >= MAX_MERGE_FAULTS;
    // Gemeldet wird im nächsten Durchlauf
    writeMerge(cfg, repo, n, { ...m, fault, ...(over ? { halt: { key: "fault", reason: `Ein Schritt ist wiederholt gescheitert: ${text}` } } : {}) });
  }
}

/** Was sich am Stand selbst entscheiden lässt: Diese Pull Requests mergt immer der Mensch (`key`, `reason`), sonst die Grundlage für den Merge. Wirft bei Störungen. */
async function mergePlan(repo: string, rule: NonNullable<Config["autoMerge"]>[string], base: string, head: string): Promise<{ key: string; reason: string } | { files: string[]; behind: number; text: boolean }> {
  const diff = JSON.parse(await gh(["api", `repos/${repo}/compare/${base}...${head}`]));
  if (diff.files.length >= 300) return { key: "files", reason: "Der Pull Request ändert zu viele Dateien, um sie vollständig zu prüfen." };
  const files = namesOf(diff);
  const manual = [...MANUAL_PATHS, ...(rule.manual ?? [])].map((p) => new RegExp(p));
  const hits = files.filter((f) => manual.some((p) => p.test(f)));
  if (hits.length) return { key: "paths", reason: `Diese Dateien mergst immer du: ${hits.slice(0, 20).join(", ")}` };
  const blocked = await protectedProblem(repo, head);
  if (blocked?.includes("ließen sich nicht prüfen")) throw new Error(blocked);
  if (blocked) return { key: "protected", reason: blocked };
  const setup = JSON.parse(Buffer.from(JSON.parse(await gh(["api", `repos/${repo}/contents/.factory/setup.json?ref=${base}`])).content, "base64").toString("utf8"));
  const missing = (rule.checks ?? []).filter((name) => !setup.checks?.[name]);
  if (missing.length) return { key: "checks", reason: `In \`.factory/setup.json\` fehlen Pflicht-Checks für den automatischen Merge: ${missing.join(", ")}` };
  if (!rule.ci) {
    const ci = await gh(["api", `repos/${repo}/contents/.github/workflows`]).then(() => true, (e) => { if (String(e).includes("(HTTP 404)")) return false; throw e; });
    if (ci) return { key: "ci-config", reason: "Das Repo hat eine CI, in der Einstellung `autoMerge` fehlen aber ihre Pflicht-Jobs." };
  }
  return { files, behind: diff.behind_by, text: onlyText(setup, diff) };
}

/**
 * Womit die Abnahme rechnen kann. `auto`: Der Runner mergt danach selbst, das steht im Schlusssatz der Abnahme. `light`: Sie darf
 * `factory-verify` auslassen, weil es auf genau diesem Stand im Bau grün war und vor dem automatischen Merge sicher noch einmal
 * läuft. Mergt am Ende der Mensch, läuft es in der Abnahme. Jeder Zweifel heißt volle Prüfung.
 */
async function acceptPlan(cfg: Config, repo: string, issue: Issue, sha: string): Promise<{ auto: boolean; light: boolean }> {
  if (!autoMergeOn(cfg, repo, issue) || ruleProblem(cfg.autoMerge![repo])) return { auto: false, light: false };
  try {
    const base = await baseHead(repo, JSON.parse(await gh(["api", `repos/${repo}`])).default_branch);
    const auto = !("key" in await mergePlan(repo, cfg.autoMerge![repo], base, sha));
    return { auto, light: auto && readBuilt(cfg, repo, issue.number) === sha };
  } catch (e) {
    log("accept:full-check", { repo, issue: issue.number, error: redact(String(e)).slice(0, 300) });
    return { auto: true, light: false }; // eine Störung jetzt ändert nichts daran, wer später mergt
  }
}

/** Ein Schritt in Richtung Merge: Bedingungen prüfen, Standard-Branch einarbeiten, prüfen lassen oder mergen. Wirft bei Störungen. */
async function mergeStep(cfg: Config, repo: string, issue: Issue, slots: { free: number }, lane: { busy: boolean }) {
  const n = issue.number, rule = cfg.autoMerge![repo];
  let m = readMerge(cfg, repo, n)!;
  const save = (change: Partial<MergeProof>) => writeMerge(cfg, repo, n, m = { ...m, ...change });
  /** Der Mensch entscheidet: einmal je Grund und Stand Bescheid geben */
  const stop = async (key: string, reason: string, detail?: string) => {
    const id = `${key}:${m.approved}`;
    if (m.told?.includes(id)) return null;
    // Mergt jetzt der Mensch, muss er wissen, was an Prüfung fehlt oder rot war
    const gap = m.verified === m.approved || detail ? "" : m.problem ? `⚠️ Die Prüfung vor dem Merge war zuletzt rot:\n\`\`\`\n${m.problem}\n\`\`\`\n\n`
      : m.light ? "⚠️ `factory-verify` lief bisher nur im Bau. Die Abnahme hat es ausgelassen, weil es vor dem Merge noch einmal laufen sollte.\n\n" : "";
    log("merge:stopped", { repo, issue: n, reason });
    await comment(repo, n, "notice", `### ✋ Nicht automatisch gemergt\n\n**Grund:** ${reason}\n\n${detail ? "```\n" + detail + "\n```\n\n" : ""}${gap}_Der Pull Request wartet auf dich: prüfen und selbst mergen, oder den Änderungswunsch hier ins Issue schreiben._`);
    save({ told: [...(m.told ?? []), id] });
    return null;
  };
  /** Wie `stop`, aber endgültig für diesen Stand. Erst festhalten: Scheitert der Kommentar, holt ihn der nächste Durchlauf nach */
  const halt = (key: string, reason: string, detail?: string) => { save({ halt: { key, reason, detail } }); return stop(key, reason, detail); };

  /** Will der Mensch noch etwas, und ist der Pull Request noch der abgenommene? null = nicht weitermachen */
  const ready = async (): Promise<{ now: Issue; pr: any; branch: string } | null> => {
    const now: Issue & { state: string } = JSON.parse(await gh(["issue", "view", String(n), "-R", repo, "--json", "state,number,title,body,url,labels,comments"]));
    const saved = getState(cfg, repo, n);
    if (now.state !== "OPEN" || !now.labels.some((l) => l.name === cfg.label) || stageOf(now) !== "review" || !autoMergeOn(cfg, repo, now)) return null;
    if (nextStep(cfg, now, saved) || unseenComments(cfg, now, saved).length) return null;
    if (m.halt) return stop(m.halt.key, m.halt.reason, m.halt.detail);
    const wrong = ruleProblem(rule);
    if (wrong) return stop(`config-${hash(wrong).slice(0, 8)}`, `Die Einstellung \`autoMerge\` für dieses Repo ist falsch: ${wrong}`);
    const pin = readPin(cfg, repo, n);
    if (pin === "unlesbar" || (pin?.workflow === "pocock" && pin.body !== hash(now.body ?? ""))) return stop("spec", "Der Text des Spec-Issues wurde nach der Abnahme geändert.");
    const found = await findPr(repo, n, "open");
    if (!found) return null;
    const pr = JSON.parse(await gh(["pr", "view", String(found.number), "-R", repo, "--json", "number,url,mergeable,isDraft,isCrossRepository,baseRefName,headRefOid,comments,reviews"]));
    const branch: string = JSON.parse(await gh(["api", `repos/${repo}`])).default_branch;
    if (pr.isDraft || pr.isCrossRepository || pr.baseRefName !== branch) return stop("pr", "Der Pull Request ist ein Entwurf, kommt aus einem anderen Repo oder zielt nicht auf den Standard-Branch.");
    const said = (pr.comments as Comment[]).some((c) => !c.body.includes(MARK) && isTrusted(cfg, loginOf(c)));
    const reviewed = (pr.reviews as (Comment & { state: string })[]).some((r) => r.state === "CHANGES_REQUESTED" || (!["APPROVED", "DISMISSED"].includes(r.state) && isTrusted(cfg, loginOf(r))));
    if (said || reviewed) return stop("pr-comment", "Am Pull Request steht ein Kommentar oder ein Review von dir. Die Factory liest nur das Issue.");
    const ref = await branchHead(repo, n);
    if ("problem" in ref) throw new Error(ref.problem);
    // Auch ein Merge des Standard-Branches von Hand zählt als neuer Stand: Sein Inhalt ist nicht begutachtet
    if (ref.head !== m.approved) return stop("head", `Der Branch steht auf \`${ref.head.slice(0, 7)}\`, begutachtet und abgenommen ist \`${m.approved.slice(0, 7)}\`.`);
    return pr.headRefOid === ref.head ? { now, pr, branch } : null; // sonst zieht GitHub den Pull Request noch nach
  };

  if (m.merging) {
    // Der letzte Merge-Aufruf endete unklar. Ist der Pull Request noch offen, wurde nichts gemergt
    if (!(await findPr(repo, n, "open"))) return;
    save({ merging: undefined });
  }
  const start = await ready();
  if (!start) return;
  const { pr, branch } = start, head = m.approved;
  const base = await baseHead(repo, branch);
  const plan = await mergePlan(repo, rule, base, head);
  if ("key" in plan) return stop(plan.key, plan.reason);
  const { files } = plan;
  if (pr.mergeable === "CONFLICTING") {
    if (!cfg.resolveConflicts) await stop("conflict", "Der Pull Request hat einen Konflikt mit dem Standard-Branch.");
    return; // sonst übernimmt der Konflikt-Lauf
  }
  if (pr.mergeable !== "MERGEABLE") return; // GitHub rechnet noch
  if (m.verified !== head && (m.runs ?? 0) >= MAX_MERGE_RUNS) return halt("red", "Die letzte Prüfung vor dem Merge ist zweimal gescheitert.", m.problem);

  // Ab hier gehört die Spur diesem Issue
  lane.busy = true;
  if (plan.behind !== 0) {
    const out = await gh(["api", "-X", "POST", `repos/${repo}/merges`, "-f", `base=factory/${n}`, "-f", `head=${base}`, "-f", `commit_message=Merge ${branch} in factory/${n}`]);
    if (!out.trim()) return; // schon enthalten
    const { sha, parents } = JSON.parse(out);
    // Nur dieser Antwort glaubt der Runner. Geht sie verloren, passt der Branch nicht mehr zur Freigabe und der Mensch entscheidet
    if (parents.length === 2 && parents[0].sha === head && parents[1].sha === base) writeMerge(cfg, repo, n, { approved: sha, told: m.told, ...(m.light ? { light: true } : {}), ...(m.problem ? { runs: m.runs, problem: m.problem } : {}) });
    log("merge:base-merged", { repo, issue: n, base, sha });
    return;
  }
  if (m.verified !== head) {
    if (slots.free <= 0) return;
    save({ text: plan.text }); // vor dem Start: Das Ergebnis wird daran gemessen
    await launchMergeCheck(cfg, repo, n, head, branch);
    slots.free--;
    save({ runs: (m.runs ?? 0) + 1 });
    return;
  }
  if (rule.ci) {
    const ci = await ciProblem(repo, head, files, rule.ci);
    if (ci?.stop) { lane.busy = false; await halt("ci", ci.stop); return; }
    if (ci?.wait) {
      if (!m.since) save({ since: Date.now() });
      if (Date.now() - m.since! <= MERGE_WAIT_MS) return;
      lane.busy = false;
      await halt("ci-wait", `Die CI ist nach zwei Stunden nicht fertig oder nie gestartet: ${ci.wait}`);
      return;
    }
  }
  // Unmittelbar vor dem Merge noch einmal nachsehen: Kommentar, Label, Stand
  const last = await ready();
  if (!last || await baseHead(repo, branch) !== base) return; // Standard-Branch gerade bewegt: nächster Durchlauf arbeitet ihn ein
  save({ merging: base });
  try { await gh(["api", "-X", "PUT", `repos/${repo}/pulls/${pr.number}/merge`, "-f", `sha=${head}`, "-f", "merge_method=merge"]); }
  catch (e) { if (/HTTP 4\d\d/.test(String(e))) save({ merging: undefined }); throw e; } // sonst unklar: Der nächste Durchlauf sieht nach
  log("merge:merged", { repo, issue: n, pr: pr.number, head });
  await markDone(cfg, repo, last.now, pr);
  issue.labels = last.now.labels; // für die Vorschau
}

/** PR gemergt → Fertig, Ablage des Issues aufräumen. Hat der Runner gemergt, erst den Abschluss melden: Danach ist der Nachweis weg. */
async function markDone(cfg: Config, repo: string, issue: Issue, pr: { number: number; url: string }) {
  const n = issue.number, m = readMerge(cfg, repo, n);
  if (m?.merging) {
    try {
      const { merge_commit_sha } = JSON.parse(await gh(["api", `repos/${repo}/pulls/${pr.number}`]));
      const parents: string[] = JSON.parse(await gh(["api", `repos/${repo}/commits/${merge_commit_sha}`])).parents.map((x: any) => x.sha);
      if (parents[1] === m.approved) { // sonst hat der Mensch einen anderen Stand gemergt
        // Zwischen der letzten Abfrage und dem Merge kann der Standard-Branch gewandert sein. Der Merge kennt dafür keine Bedingung.
        await comment(repo, n, "merged", `### 🚀 Automatisch gemergt: ${pr.url}\n\nCode-Review und Abnahme bestanden, ${m.text ? "nur Text geändert: Schlüsselsuche grün, übrige Checks übersprungen" : "Checks grün"} auf \`${m.approved.slice(0, 7)}\`${cfg.autoMerge?.[repo]?.ci ? ", CI geprüft" : ""}. Ausgeliefert ist damit noch nichts.` +
          (parents[0] === m.merging ? "" : `\n\n⚠️ Der Standard-Branch hat sich im selben Moment bewegt (geprüft auf \`${m.merging.slice(0, 7)}\`, gemergt auf \`${parents[0].slice(0, 7)}\`). Diese Kombination ist nicht geprüft, bitte lass die Checks auf dem Standard-Branch laufen.`));
        mergeMetric(cfg, repo, n, "merged");
      }
      writeMerge(cfg, repo, n, { ...m, merging: undefined });
    } catch (e) {
      const reports = (m.reports ?? 0) + 1;
      writeMerge(cfg, repo, n, { ...m, reports });
      log("merge:report-error", { repo, issue: n, reports, error: redact(String(e)).slice(0, 300) });
      if (reports < MAX_MERGE_REPORTS) throw e; // nächster Durchlauf, danach ohne Kommentar abschließen
    }
  }
  await setStage(repo, issue, "done");
  await syncBoard(cfg, issue.url, "done");
  for (const dir of [jobDir, scenarioDir, mergeDir]) rmSync(dir(cfg, repo, n), { recursive: true, force: true });
  for (const file of [stateFile, pinFile, inspectionFile, conflictFile, builtFile, mergeFile]) rmSync(file(cfg, repo, n), { force: true });
  log("job:done", { repo, issue: n });
}

// ---------- Vorschau pro Pull Request (optional) ----------

const caddyfile = () => process.env.FACTORY_CADDYFILE ?? "/etc/software-factory/Caddyfile"; // die Tests schreiben woandershin
const PREVIEW_PORT = (slot: number) => 4000 + slot; // von außen erreichbar (mit Passwort)
const INTERNAL_PORT = (slot: number) => 5000 + slot; // nur lokal, dahinter läuft die App
let caddyHash: string | null = null;
let caddyFresh = false; // Caddy einmal pro Runner-Start neu aufsetzen (Konfiguration kann sich geändert haben)
const previewNoticePosted = new Set<string>();
/** So oft darf die Vorschau eines Stands abstürzen. Danach startet sie erst bei neuem Stand oder nach einem Neustart des Runners wieder. */
const MAX_PREVIEW_CRASHES = 3;
const previewCrashes = new Map<string, { sha: string; count: number; log: string; told?: boolean }>(); // Schlüssel: repo#issue

type Preview = { name: string; repo: string; issue: number; sha: string; slot: number; running: boolean; reason: string };

async function listPreviews(): Promise<Preview[]> {
  const names = (await docker(["ps", "-a", "--filter", "label=sf.preview=1", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
  const result: Preview[] = [];
  for (const name of names) {
    const info = JSON.parse(await docker(["inspect", name]))[0];
    const l = info.Config.Labels, st = info.State;
    const reason = st.Error ? `Docker konnte sie nicht starten: ${st.Error}` : st.OOMKilled ? "Der Arbeitsspeicher reichte nicht (Einstellung preview.memory)." : `Die App hat sich beendet (Exit-Code ${st.ExitCode}).`;
    result.push({ name, repo: l["sf.repo"], issue: Number(l["sf.issue"]), sha: l["sf.sha"], slot: Number(l["sf.slot"]), running: st.Running, reason });
  }
  return result;
}

export const previewLink = (cfg: Config, slot: number) =>
  cfg.preview?.domain ? `https://${cfg.preview.domain}:${PREVIEW_PORT(slot)}` : `http://${cfg.preview?.host}:${PREVIEW_PORT(slot)}`;

export function caddyConfig(cfg: Config, slots: number[], hash: string): string {
  const domain = cfg.preview?.domain;
  // Mit Domain holt Caddy selbst ein Zertifikat (Ports 80 und 443 müssen erreichbar sein). Ohne Domain nur HTTP.
  const global = domain ? `{\n  admin localhost:2019\n}` : `{\n  auto_https off\n  admin localhost:2019\n}`;
  const blocks = slots.map((slot) =>
    `${domain ? `${domain}:${PREVIEW_PORT(slot)}` : `:${PREVIEW_PORT(slot)}`} {\n  basic_auth {\n    factory ${hash}\n  }\n  reverse_proxy 127.0.0.1:${INTERNAL_PORT(slot)}\n}`);
  if (domain) blocks.unshift(`${domain} {\n  respond "Software Factory: Vorschauen laufen auf eigenen Ports." 200\n}`);
  return `${global}\n\n${blocks.join("\n\n")}\n`;
}

async function writeCaddy(cfg: Config, previews: Preview[]) {
  if (!cfg.preview) return;
  if (!caddyHash) caddyHash = (await docker(["run", "--rm", "caddy:2-alpine", "caddy", "hash-password", "--plaintext", cfg.preview.password])).trim();
  writeFileSync(caddyfile(), caddyConfig(cfg, previews.map((p) => p.slot), caddyHash));
  const running = (await docker(["ps", "--filter", "name=^sf-caddy$", "--format", "{{.Names}}"])).trim();
  if (!running || !caddyFresh) {
    await docker(["rm", "-f", "sf-caddy"]).catch(() => {});
    // Zertifikate liegen im Volume sf-caddy-data und überleben Neustarts
    await docker(["run", "-d", "--name", "sf-caddy", "--network", "host", "--restart", "unless-stopped",
      "-v", `${caddyfile()}:/etc/caddy/Caddyfile:ro`, "-v", "sf-caddy-data:/data", "caddy:2-alpine"]);
    caddyFresh = true;
  } else {
    await docker(["exec", "sf-caddy", "caddy", "reload", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]);
  }
}

const previewDir = (cfg: Config, name: string) => join(cfg.dataDir, "previews", name);

/** Text aus Docker für einen Codeblock: ohne Farbcodes, Zugangsdaten und Ausbruch aus dem Block. */
const plain = (text: string) => redact(text.replace(/\x1b\[[\d;?]*[A-Za-z]/g, "")).replace(/```/g, "'''").trim();

/** Meldet einmal je Stand am Pull Request, dass die Vorschau nicht läuft. */
async function tellCrash(repo: string, pr: { number: number; sha: string }, crash: { count: number; log: string; told?: boolean }) {
  const mark = `${MARK}preview-failed:${pr.sha} -->`;
  const comments = JSON.parse(await gh(["pr", "view", String(pr.number), "-R", repo, "--json", "comments"])).comments as Comment[];
  if (!comments.some((c) => isFactoryComment(c) && c.body.includes(mark))) {
    await gh(["pr", "comment", String(pr.number), "-R", repo, "--body-file", "-"],
      `${mark}\n### ⚠️ Keine Vorschau für \`${pr.sha.slice(0, 7)}\`\n\nDie Vorschau ist ${crash.count}-mal gescheitert, die Factory startet sie für diesen Stand nicht mehr. Grund und letzte Ausgabe:\n\n` +
      "```\n" + crash.log + "\n```\n\n" +
      "_Beendet sich die App gleich nach dem Start, fehlt oft `install` oder `preview` in `.factory/setup.json`. Ein neuer Stand am Pull Request versucht es wieder, ein Neustart der Factory auch._");
  }
  crash.told = true;
  log("preview:gave-up", { repo, pr: pr.number, sha: pr.sha });
}

/** Startet/aktualisiert Vorschauen für offene Factory-PRs und räumt alte weg. */
async function syncPreviews(cfg: Config, repo: string, issues: Issue[]) {
  if (!cfg.preview) return;
  const max = cfg.preview.max ?? 1;
  let previews = (await listPreviews()).filter((p) => p.repo === repo);
  const wanted = new Map<number, { url: string; number: number; sha: string }>();
  for (const issue of issues.filter((i) => stageOf(i) === "review")) {
    const pr = JSON.parse(await gh(["pr", "list", "-R", repo, "--head", `factory/${issue.number}`, "--state", "open", "--json", "number,url,headRefOid"]))[0];
    if (pr) wanted.set(issue.number, { url: pr.url, number: pr.number, sha: pr.headRefOid });
  }

  let changed = !caddyFresh;
  // Weg mit Vorschauen ohne offenen PR, mit altem Stand oder abgestürzt
  for (const p of previews) {
    const w = wanted.get(p.issue);
    if (!w || w.sha !== p.sha || !p.running) {
      if (w && w.sha === p.sha) {
        const key = `${repo}#${p.issue}`, old = previewCrashes.get(key);
        const out = await docker(["logs", "--tail", "30", p.name]).catch(() => "");
        previewCrashes.set(key, { sha: p.sha, count: old?.sha === p.sha ? old.count + 1 : 1, log: `${plain(p.reason).slice(0, 500)}\n${plain(out).slice(-2000)}`.trim() });
      }
      await docker(["rm", "-f", p.name]).catch(() => {});
      rmSync(previewDir(cfg, p.name), { recursive: true, force: true });
      log("preview:stopped", { repo, issue: p.issue, reason: !w ? "kein offener PR" : w.sha !== p.sha ? "neuer Stand" : "abgestürzt" });
      changed = true;
    }
  }
  const all = await listPreviews();
  previews = all.filter((p) => p.repo === repo);
  const usedSlots = new Set(all.map((p) => p.slot));

  const startPreview = async (issueNr: number, pr: { number: number; sha: string }) => {
    if (previews.some((p) => p.issue === issueNr)) return;
    const crash = previewCrashes.get(`${repo}#${issueNr}`);
    if (crash?.sha === pr.sha && crash.count >= MAX_PREVIEW_CRASHES) {
      if (!crash.told) await tellCrash(repo, pr, crash);
      return;
    }
    const slot = Array.from({ length: max }, (_, i) => i + 1).find((s) => !usedSlots.has(s));
    if (!slot) { log("preview:no-slot", { repo, issue: issueNr }); return; }
    usedSlots.add(slot);
    const name = `sf-preview-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}-${issueNr}`;
    const image = await imageFor(cfg, repo);

    // 1. Quellcode in einem kurzen Container mit GitHub-Zugang holen …
    const src = previewDir(cfg, name);
    rmSync(src, { recursive: true, force: true });
    mkdirSync(src, { recursive: true });
    chownSync(src, CONTAINER_UID, CONTAINER_UID);
    const ghToken = await containerToken();
    await docker(["run", "--rm", "-e", `REPO=${repo}`, "-e", `BRANCH=factory/${issueNr}`, "-e", "GH_TOKEN",
      "-v", `${src}:/src`, "--entrypoint", "bash", image, "-c",
      `gh auth setup-git >/dev/null && gh repo clone "$REPO" /src/app -- --quiet --depth 1 --branch "$BRANCH"`], { GH_TOKEN: ghToken });

    // 2. … und die App ohne jegliche Zugangsdaten starten
    await docker(["run", "-d", "--name", name,
      "--label", "sf.preview=1", "--label", `sf.repo=${repo}`, "--label", `sf.issue=${issueNr}`,
      "--label", `sf.sha=${pr.sha}`, "--label", `sf.slot=${slot}`,
      "-p", `127.0.0.1:${INTERNAL_PORT(slot)}:3000`,
      "--memory", cfg.preview.memory ?? "1500m", "--pids-limit", "2048",
      "-v", `${src}/app:/app`, "--entrypoint", "/factory/preview.sh", image]);
    changed = true;
    const link = previewLink(cfg, slot);
    log("preview:started", { repo, issue: issueNr, pr: pr.number, url: link });

    const key = `${repo}#${pr.number}`;
    if (!previewNoticePosted.has(key)) {
      const comments = JSON.parse(await gh(["pr", "view", String(pr.number), "-R", repo, "--json", "comments"])).comments as Comment[];
      if (!comments.some((c) => isFactoryComment(c) && c.body.includes(`${MARK}preview -->`))) {
        await gh(["pr", "comment", String(pr.number), "-R", repo, "--body-file", "-"],
          `${MARK}preview -->\n### 🔍 Vorschau zum Durchklicken\n\n${link}\n\nLogin: \`factory\` · Passwort: steht in \`/etc/software-factory/config.json\` auf dem Server.\n\n_Die Vorschau braucht nach jedem neuen Stand 1–2 Minuten zum Starten. Nach Merge oder Schließen des PRs wird sie entfernt._`);
      }
      previewNoticePosted.add(key);
    }
  };
  // Scheitert eine Vorschau, bekommen die anderen Pull Requests ihre trotzdem
  for (const [issueNr, pr] of wanted) {
    await startPreview(issueNr, pr).catch((e) => log("preview:error", { repo, issue: issueNr, error: redact(String(e)).slice(0, 300) }));
  }
  if (changed) await writeCaddy(cfg, await listPreviews());
}

// ---------- Verbesserungs-Lauf ----------
// Wertet alle bisherigen Läufe aus und schlägt Änderungen an Playbook/Skills als PR im Factory-Repo vor.
// Auslöser: `factory-improve` (legt eine Anforderungs-Datei an) oder automatisch alle improve.everyDays Tage.
// Belegt einen Agent-Platz wie jeder andere Lauf.

async function improveRunning(cfg: Config): Promise<boolean> {
  const lines = (await docker(["ps", "-a", "--filter", "label=sf.improve=1", "--format", "{{.Names}}|{{.State}}|{{.RunningFor}}"])).trim().split("\n").filter(Boolean);
  let running = false;
  for (const line of lines) {
    const [name, state] = line.split("|");
    if (state === "running") {
      const started = JSON.parse(await docker(["inspect", name]))[0].State.StartedAt;
      if ((Date.now() - Date.parse(started)) / 60000 <= cfg.jobTimeoutMinutes) { running = true; continue; }
      log("improve:timeout", { container: name });
      await docker(["kill", name]).catch(() => {});
    }
    const out = await docker(["logs", "--tail", "5", name]).catch(() => "");
    log("improve:finished", { container: name, tail: redact(out.trim().slice(-600)) });
    await docker(["rm", "-f", name]).catch(() => {});
  }
  return running;
}

async function maybeImprove(cfg: Config, freeSlots: number) {
  if (freeSlots <= 0) return;
  const requested = join(cfg.dataDir, "improve-requested");
  const lastRun = join(cfg.dataDir, "improve-last");
  const days = cfg.improve?.everyDays;
  const due = !!days && (!existsSync(lastRun) || Date.now() - statSync(lastRun).mtimeMs > days * 86400000);
  if (!existsSync(requested) && !due) return;
  rmSync(requested, { force: true });
  if (!cfg.factoryRepo) { log("improve:error", { error: "factoryRepo fehlt in der Config" }); return; }
  writeFileSync(lastRun, new Date().toISOString());

  const work = join(cfg.dataDir, "improve-work");
  const runs = join(cfg.dataDir, "runs");
  const metrics = join(cfg.dataDir, "metrics.jsonl");
  mkdirSync(work, { recursive: true }); mkdirSync(runs, { recursive: true });
  if (!existsSync(metrics)) writeFileSync(metrics, "");
  chownSync(work, CONTAINER_UID, CONTAINER_UID);
  const ghToken = await containerToken();
  const authVar = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  await docker(["run", "-d", "--name", "sf-improve", "--label", "sf.improve=1",
    ...agentLimits(cfg),
    "-e", `REPO=${cfg.factoryRepo}`, "-e", `MODEL=${cfg.model}`, "-e", "GH_TOKEN", "-e", authVar,
    "-v", `${work}:/work`, "-v", `${runs}:/data/runs:ro`, "-v", `${metrics}:/data/metrics.jsonl:ro`,
    "--entrypoint", "/factory/improve.sh", cfg.image], { GH_TOKEN: ghToken });
  log("improve:started", { repo: cfg.factoryRepo });
}

// ---------- Hauptschleife ----------

/** Ein Lauf ging verloren (z. B. Server-Neustart): einmal automatisch neu starten, danach entscheidet der Mensch. */
async function lostJob(cfg: Config, repo: string, issue: Issue, phase: Phase): Promise<boolean> {
  const s = getState(cfg, repo, issue.number);
  if ((s.lostRetries ?? 0) < 1) { setState(cfg, repo, issue.number, { ...s, lostRetries: (s.lostRetries ?? 0) + 1 }); return true; }
  await setStage(repo, issue, "failed");
  await syncBoard(cfg, issue.url, "failed");
  await comment(repo, issue.number, `failed:${phase}`,
    `### ⚠️ Der Lauf ist wiederholt verloren gegangen\n\nDie Factory startet ihn nicht noch einmal automatisch, damit keine Endlosschleife entsteht.\n\n_Schreib einen Kommentar, dann versucht sie es erneut._`);
  setState(cfg, repo, issue.number, { seen: s.seen, fresh: s.fresh, auto: s.auto });
  return false;
}

/**
 * Was mit einem Issue ohne laufenden Container als Nächstes zu tun ist. `lost` = der Job ist verschwunden.
 * `auto` = Zählerstand, wenn nur Kommentare aus laufenden Jobs den Bau auslösen.
 */
function nextStep(cfg: Config, issue: Issue, s: IssueState): { phase: Phase; mode: Mode; lost?: boolean; auto?: number } | null {
  const marker = lastFactoryMarker(issue);
  const answers = humanCommentsSinceFactory(cfg, issue);
  const answered = answers.length > 0;
  const unseen = unseenComments(cfg, issue, s);
  const auto = s.auto ?? 0;
  // Wünsche, die während eines Laufs kamen. Code-Review und Abnahme setzen nichts um, deshalb gehen sie in den Bau.
  const wishes = !!s.seen && unseen.some((c) => !answers.includes(c));
  const change = { phase: "build", mode: "change-request" } as const;
  const tested = marker?.phase === "accept" || marker?.phase === "inspect";
  switch (stageOf(issue)) {
    case "new": return { phase: "check", mode: "new" };
    case "checking": return { phase: "check", mode: "retry", lost: !s.relaunch };
    case "approved": return { phase: "build", mode: "new" };
    case "working":
      if (marker?.status === "rework") return { phase: "build", mode: "rework" }; // Rückgabe aus Code-Review oder Abnahme
      return { phase: "build", mode: s.relaunch === "change-request" || s.relaunch === "conflict" ? s.relaunch : "retry", lost: !s.relaunch };
    case "inspecting": // Ob Code-Review oder Abnahme dran ist, entscheidet tickRepo am Nachweis
    case "accepting":
      return s.seen && unseen.length && auto < MAX_AUTO ? { ...change, auto: auto + 1 } : { phase: "accept", mode: "new", auto };
    case "question": if (answered && wishes && tested) return change;
      return answered ? { phase: marker?.phase ?? "check", mode: "answer" } : null;
    case "rejected": return answered ? { phase: "check", mode: "answer" } : null;
    case "failed": if (answered && wishes && tested) return change;
      return answered ? { phase: marker?.phase ?? "build", mode: "retry" } : null;
    case "review":
      if (unseen.some((c) => answers.includes(c))) return change;
      return wishes && auto < MAX_AUTO ? { ...change, auto: auto + 1 } : null;
    default: return null;
  }
}

/** Kollidiert der PR im Review mit dem Standard-Branch? Höchstens ein Lauf je Stand, und nur, wenn der Mensch nichts Offenes hat. */
async function findConflict(cfg: Config, repo: string, issue: Issue, s: IssueState): Promise<{ base: string; prUrl: string } | null> {
  if (!cfg.resolveConflicts || stageOf(issue) !== "review" || unseenComments(cfg, issue, s).length) return null;
  const known = readConflict(cfg, repo, issue.number);
  if (known.unresolved) return null;
  // Geänderte Spec bei pocock: Sie gilt erst nach einem Kommentar und geht dann in die Prüfung
  const pin = readPin(cfg, repo, issue.number);
  if (pin === "unlesbar" || (pin?.workflow === "pocock" && pin.body !== hash(issue.body ?? ""))) return null;
  const [pr] = JSON.parse(await gh(["pr", "list", "-R", repo, "--head", `factory/${issue.number}`, "--state", "open", "--json", "url,mergeable"]));
  if (pr?.mergeable !== "CONFLICTING") return null; // UNKNOWN: GitHub rechnet noch, nächster Durchlauf
  const base = await baseHead(repo);
  // Im Review noch offen heißt: Der Start ist gescheitert, also nachholen
  return known.tried === base && !known.open ? null : { base, prUrl: pr.url };
}

const MAX_NEEDS = 20; // jede Nummer kostet je Durchlauf bis zu eine Abfrage
/**
 * Voraussetzungen aus dem Issue-Text: eigene Zeile `Braucht: #120, #121`, auch als Listenpunkt oder fett. `unclear` = eine
 * Nummer steht da, aber in anderer Form. Dann lieber nachfragen als still starten. Zitate und Sätze ohne Nummer zählen nicht,
 * Codeblöcke schon: Sonst ginge hinter einem falsch erkannten Block eine echte Zeile verloren. Zeilenweise und mit Längengrenze, weil der Text von Fremden stammen kann.
 */
export function readNeeds(body: string): { needs: number[]; unclear: boolean } {
  const needs = new Set<number>();
  const number = /#\d+(?!\w)|^\d+(?:[\s,]+\d+)*$|(?:PROJ|GH)-\d|\/(?:issues|pull)\/\d/i;
  let unclear = false, heading = false; // heading = „Braucht:“ ohne Inhalt, Nummern folgen vielleicht
  for (const full of body.split(/\r?\n/)) {
    const line = full.slice(0, 500);
    if (heading && line.trim()) { unclear ||= number.test(line.replace(/^\s*(?:[-*+]\s+|\d+\.\s+)?/, "").trim()) && !/Braucht/i.test(line); heading = false; }
    const m = line.match(/^[\s*_#+\-\d.[\]]*Braucht[\s*_]*(:?)(.*)$/i);
    if (!m) continue;
    const rest = m[2].replace(/^[\s*_]+/, "").replace(/[\s*_.]+$/, "");
    const list = /^#\d+(?:(?:\s*,\s*|\s+und\s+|\s+)#\d+)*$/i.test(rest);
    if (!rest) heading = true;
    else if (list && m[1] && full.length <= 500) for (const n of rest.matchAll(/#(\d+)/g)) needs.add(Number(n[1]));
    else if (list || (m[1] && number.test(rest))) unclear = true;
  }
  return needs.size > MAX_NEEDS ? { needs: [], unclear: true } : { needs: [...needs], unclear };
}

/** Voraussetzung nachschlagen. Nur 404 und 410 heißen „gibt es nicht“, eine Störung wirft und der nächste Durchlauf versucht es wieder. */
async function lookupNeed(repo: string, n: number, listed: Issue[]): Promise<{ state: "done" | "open" | "dropped" | "missing"; label?: string; body?: string; notStarted?: boolean }> {
  let x: any = listed.find((i) => i.number === n); // offene Issues der Factory sind schon geladen
  try { x = x ? { ...x, state: "open" } : JSON.parse(await gh(["api", `repos/${repo}/issues/${n}`])); }
  catch (e) { if (/\(HTTP 4(?:04|10)\)/.test(String(e))) return { state: "missing" }; throw e; }
  const stage = stageOf({ labels: x.labels ?? [] });
  if (stage === "done") return { state: "done" }; // gemergt, aber noch nicht geschlossen
  if (x.state !== "closed") return { state: "open", label: stage ? STATUS[stage]?.name : x.labels?.some((l: any) => l.name.startsWith("factory")) ? undefined : "nicht bei der Factory", body: x.body ?? "", notStarted: !stage || stage === "new" || stage === "rejected" };
  if (x.pull_request) return { state: x.pull_request.merged_at ? "done" : "dropped" };
  return { state: ["not_planned", "duplicate"].includes(x.state_reason) ? "dropped" : "done" };
}

/** Wartet das Issue noch auf andere? Dann steht es in „Neu“, und der Grund steht einmal als Kommentar da. */
async function isWaiting(cfg: Config, repo: string, issue: Issue, saved: IssueState, { needs, unclear }: ReturnType<typeof readNeeds>, listed: Issue[]): Promise<boolean> {
  const open: string[] = [], problems: string[] = [];
  if (unclear) problems.push(`Die Zeile \`Braucht:\` ist nicht lesbar. Schreib sie so, ohne weiteren Text: \`Braucht: #120, #121\`. Es zählen nur Nummern aus diesem Repo, höchstens ${MAX_NEEDS}.`);
  for (const n of needs) {
    if (n === issue.number) { problems.push(`#${n} ist dieses Issue selbst.`); continue; }
    const { state, label, body, notStarted } = await lookupNeed(repo, n, listed);
    if (state === "open") open.push(label ? `#${n} (${label})` : `#${n}`);
    if (body && notStarted && readNeeds(body).needs.includes(issue.number)) problems.push(`#${n} wartet selbst auf dieses Issue. So startet keins von beiden.`);
    if (state === "dropped") problems.push(`#${n} wurde geschlossen, aber nicht umgesetzt.`);
    if (state === "missing") problems.push(`#${n} gibt es nicht.`);
  }
  if (!open.length && !problems.length) return false;
  // Erst das Label: Nach dem Hinweis gälte die Antwort auf eine Ablehnung als erledigt
  if (stageOf(issue) !== "new") await setStage(repo, issue, "new");
  await syncBoard(cfg, issue.url, "new");
  // Nicht bei jeder erledigten Voraussetzung neu melden, nur bei geänderter Zeile oder neuem Problem
  const key = JSON.stringify([needs, problems]);
  if (saved.waiting === key) return true;
  await comment(repo, issue.number, "notice", [
    "### ⏳ Dieses Issue wartet noch", "",
    ...(open.length ? [`Zuerst müssen fertig sein: ${open.join(", ")}. Danach startet die Factory hier von selbst.`, ""] : []),
    ...(problems.length ? ["**Hier bist du gefragt:**", ...problems.map((p) => `- ${p}`), ""] : []),
    "_Zum Ändern den Text des Issues bearbeiten. Ohne die Zeile `Braucht:` wartet es nicht mehr._",
  ].join("\n"));
  setState(cfg, repo, issue.number, { ...saved, waiting: key });
  log("issue:waiting", { repo, issue: issue.number, open, problems: problems.length });
  return true;
}

async function tickRepo(cfg: Config, repo: string, containers: Container[], slots: { free: number }) {
  const issues: Issue[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", cfg.label, "--state", "open",
    "--json", "number,title,body,url,labels,comments", "--limit", "100"]));
  issues.sort((a, b) => a.number - b.number); // älteste zuerst
  const openNumbers = new Set(issues.map((i) => i.number));

  // Label entfernt oder Issue geschlossen → laufenden Job stoppen und als beendet erfassen
  for (const c of containers.filter((c) => c.repo === repo && !openNumbers.has(c.issue))) {
    log("job:stopped", { repo, issue: c.issue, reason: "Label entfernt oder Issue geschlossen" });
    await docker(["kill", c.name]).catch(() => {});
    await docker(["rm", "-f", c.name]).catch(() => {});
    if (c.phase === "merge") rmSync(mergeDir(cfg, repo, c.issue), { recursive: true, force: true });
    slots.free++;
  }

  // Alte Labels aus der ersten Version umstellen
  for (const issue of issues) {
    const legacy = LEGACY[stageOf(issue) ?? ""];
    if (legacy) await setStage(repo, issue, legacy);
  }

  // Review abgeschlossen: PR gemergt → Fertig
  const closed: Issue[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", "factory:review", "--state", "closed",
    "--json", "number,title,body,url,labels,comments", "--limit", "20"]));
  for (const issue of [...closed, ...issues.filter((i) => stageOf(i) === "review")]) {
    // Ein Issue, dessen Abschluss scheitert, darf die anderen nicht aufhalten
    try {
      const pr = await findPr(repo, issue.number, "merged");
      if (pr) await markDone(cfg, repo, issue, pr);
    } catch (e) { log("done:error", { repo, issue: issue.number, error: String(e) }); }
  }

  const lane = { busy: containers.some((c) => c.repo === repo && c.phase === "merge" && openNumbers.has(c.issue)) };
  const handle = async (issue: Issue) => {
    const status = stageOf(issue);
    const running = containers.find((c) => c.repo === repo && c.issue === issue.number && openNumbers.has(c.issue));
    if (running) {
      // Genauen Schritt aus dem laufenden Job aufs Board bringen
      const step = readJobJson(join(jobDir(cfg, repo, issue.number), "status.json"), 10_000)?.step || undefined;
      if (status) await syncBoard(cfg, issue.url, status, step);
      return;
    }
    if (!status) { await setStage(repo, issue, "new"); }
    const current = stageOf(issue)!;
    await syncBoard(cfg, issue.url, current);
    if (current === "done") return;

    // Obergrenze erreicht: einmal Bescheid geben, ab dann löst nur ein neuer Kommentar etwas aus
    const saved = getState(cfg, repo, issue.number);
    if (current === "review" && saved.auto === MAX_AUTO && !nextStep(cfg, issue, saved) && unseenComments(cfg, issue, saved).length) {
      await comment(repo, issue.number, "notice", `### ✋ Kommentare aus laufenden Jobs haben ${MAX_AUTO} Bau-Läufe in Folge ausgelöst\n\nWeitere startet die Factory nicht von selbst. _Ist noch etwas offen, schreib es bitte noch einmal hier._`);
      setState(cfg, repo, issue.number, { ...saved, auto: MAX_AUTO + 1 });
      return;
    }
    // Ein gemeinsamer Platz-Pool für alle Phasen. Ohne freien Platz bleibt das Issue in seinem Status und kommt beim nächsten Durchlauf dran.
    if (!nextStep(cfg, issue, saved) && !(slots.free > 0 && await findConflict(cfg, repo, issue, saved))) return autoMerge(cfg, repo, issue, slots, lane);
    if (slots.free <= 0) return;
    // Die Liste kann Minuten alt sein: mit dem aktuellen Issue entscheiden und starten
    const now: Issue & { state: string } = JSON.parse(await gh(["issue", "view", String(issue.number), "-R", repo, "--json", "state,number,title,body,url,labels,comments"]));
    if (now.state !== "OPEN" || !now.labels.some((l) => l.name === cfg.label)) return;
    let next: { phase: Phase; mode: Mode; lost?: boolean; auto?: number } | null = nextStep(cfg, now, saved);
    const conflict = next ? null : await findConflict(cfg, repo, now, saved);
    if (conflict) next = { phase: "build", mode: "conflict" };
    if (!next) return;
    const needs = next.phase === "check" && ["new", "rejected"].includes(stageOf(now) ?? "new") ? readNeeds(now.body ?? "") : null;
    if (needs && (needs.needs.length || needs.unclear) && await isWaiting(cfg, repo, now, saved, needs, issues)) return;
    const prUrl = conflict ? conflict.prUrl : ["inspect", "accept"].includes(next.phase) || ["rework", "change-request", "conflict"].includes(next.mode) ? (await findPr(repo, issue.number, "open"))?.url : undefined;
    if (next.mode === "change-request" && !prUrl) {
      if (stageOf(now) === "review") return;
      if (["inspecting", "accepting"].includes(stageOf(now)!)) next = { phase: "accept", mode: "new" };
    }
    // Jeder Weg in die Abnahme führt hier vorbei: ohne Nachweis für genau diesen Commit zuerst das Code-Review
    let sha: string | undefined;
    const inspection = readInspection(cfg, repo, issue.number);
    if (next.phase === "accept" || next.phase === "inspect") {
      if (cfg.inspectModel) {
        const branch = await branchHead(repo, issue.number);
        if ("problem" in branch) {
          log("inspect:no-head", { repo, issue: issue.number, problem: branch.problem });
          if (!branch.missing) return; // Störung: nächster Durchlauf
          await setStage(repo, now, "failed");
          await syncBoard(cfg, now.url, "failed");
          await comment(repo, issue.number, "failed:build", `### ⚠️ Der nächste Lauf wurde nicht gestartet\n\n**Grund:** ${branch.problem}\n\n_Schreib einen Kommentar, dann baut die Factory erneut._`);
          return;
        }
        sha = branch.head;
      }
      next.phase = cfg.inspectModel && inspection.passed !== sha ? "inspect" : "accept";
    }
    if (next.lost && !(await lostJob(cfg, repo, now, next.phase))) return;

    let extra: string | undefined;
    if (needs?.needs.length || (needs && saved.waiting)) extra = `${needs.needs.length ? `Voraussetzungen aus \`Braucht:\` sind erledigt: ${needs.needs.map((n) => `#${n}`).join(", ")}. ` : ""}Ein früherer Hinweis, dass das Issue wartet, gilt nicht mehr.`;
    const plan = next.phase === "accept" && sha ? await acceptPlan(cfg, repo, now, sha) : undefined;
    if (next.phase === "accept" || next.phase === "inspect") {
      const inspect = next.phase === "inspect", reworks = reworksSinceApproval(now, next.phase);
      extra = `${inspect ? "Review" : "Abnahme"}-Runde: ${reworks + 1}${reworks >= cfg.maxReworks ? ` (letzte Runde: keine Rückgabe mehr. Bestanden → ${inspect ? "passed" : "accepted"}, sonst unresolved)` : ""}`;
      if (inspect && inspection.last) extra += `\n- Zuletzt begutachteter Stand: ${inspection.last}. Neu ist, ohne die Änderungen vom Standard-Branch: \`git log -p --remerge-diff ${inspection.last}..HEAD --not "origin/$FACTORY_DEFAULT_BRANCH"\``;
    }
    if (plan?.light) extra += `\n- Prüfkette: \`factory-verify\` entfällt in dieser Abnahme. Es war im Bau auf genau diesem Stand (\`${sha!.slice(0, 7)}\`) grün und läuft vor dem automatischen Merge noch einmal ohne Agent. Schreib das so in den Bericht. Alles andere prüfst du wie immer, auch eine E2E-Suite, die nicht unter \`checks\` steht (außer der Branch ändert nur Text, siehe \`factory-verify --text-only\`).`;
    const known = conflict && readConflict(cfg, repo, issue.number);
    if (conflict && known && !(known.open && known.tried === conflict.base)) {
      await comment(repo, issue.number, "notice", `### 🔀 Der Pull Request kollidiert mit dem Standard-Branch\n\nDie Factory arbeitet ihn jetzt ein und löst den Konflikt. Danach wird der neue Stand wieder geprüft. Bitte warte mit Review und Merge, bis das Issue wieder in „Review“ steht.`);
      writeConflict(cfg, repo, issue.number, { ...known, tried: conflict.base, open: true });
    }
    // Prüfung, Rückgabe und Wiederholung lassen den Zähler stehen, ein Wunsch im Ruhezustand setzt ihn zurück
    await launch(cfg, repo, now, next.phase, next.mode, prUrl, extra, next.auto ?? (next.mode === "change-request" && stageOf(now) !== "working" ? 0 : saved.auto), sha, plan);
    issue.labels = now.labels; // für die Vorschau
    slots.free--;
  };
  for (const issue of issues) {
    try { await handle(issue); }
    catch (e) { log("issue:error", { repo, issue: issue.number, error: String(e) }); }
  }

  await syncPreviews(cfg, repo, issues).catch((e) => log("preview:error", { repo, error: String(e) }));
}

async function tick(cfg: Config) {
  let containers = await listContainers();

  const open = new Set<string>(); // Auswertung gescheitert: kein neuer Lauf, solange der alte nicht abgeschlossen ist
  // 1. Beendete Container auswerten, zu lange laufende stoppen und als Fehlschlag erfassen
  for (const c of containers) {
    try {
      if (!c.running) { await finish(cfg, c); continue; }
      const minutes = (Date.now() - Date.parse(c.startedAt)) / 60000;
      if (minutes > cfg.jobTimeoutMinutes) {
        log("job:timeout", { repo: c.repo, issue: c.issue, minutes: Math.round(minutes) });
        await docker(["kill", c.name]).catch(() => {});
        await finish(cfg, { ...c, running: false, exitCode: 137, finishedAt: new Date().toISOString() },
          `Zeitlimit von ${cfg.jobTimeoutMinutes} Minuten überschritten.`);
      }
    } catch (e) {
      open.add(c.name);
      log("finish:error", { repo: c.repo, issue: c.issue, error: String(e) });
    }
  }
  containers = (await listContainers()).filter((c) => c.running || open.has(c.name));
  const improving = await improveRunning(cfg);
  const slots = { free: cfg.maxParallel - containers.length - (improving ? 1 : 0) };

  // Ein fehlerhaftes Repo darf die anderen nicht blockieren
  for (const repo of cfg.repos) {
    try { await tickRepo(cfg, repo, containers, slots); }
    catch (e) { log("repo:error", { repo, error: String(e) }); }
  }

  await maybeImprove(cfg, slots.free).catch((e) => log("improve:error", { error: String(e) }));
}

async function main() {
  const once = process.argv.includes("--once");
  let cfg = loadConfig();
  if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
    log("config:error", { error: "Weder CLAUDE_CODE_OAUTH_TOKEN noch ANTHROPIC_API_KEY gesetzt" });
    process.exit(1);
  }
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN && process.env.ANTHROPIC_API_KEY) {
    log("config:warning", { warning: "Beide Login-Arten gesetzt. Es wird nur CLAUDE_CODE_OAUTH_TOKEN an die Jobs gegeben." });
  }
  CONTAINER_UID = Number((await docker(["run", "--rm", "--entrypoint", "id", cfg.image, "-u"])).trim());
  FACTORY_LOGIN = (await gh(["api", "user", "--jq", ".login"])).trim();
  await initBoard(cfg);
  log("runner:started", {
    login: FACTORY_LOGIN, allowedUsers: cfg.allowedUsers ?? [],
    preview: cfg.preview ? previewLink(cfg, 1).replace(/:4001$/, ":4001…") : "aus",
    agentZugang: agentToken(process.env) ? "eingeschränkter Token" : "voller Login",
    containerUid: CONTAINER_UID, repos: cfg.repos, maxParallel: cfg.maxParallel, model: cfg.model, workflow: cfg.workflow,
  });
  while (true) {
    try {
      cfg = loadConfig();
      await tick(cfg);
    } catch (e) {
      log("tick:error", { error: String(e) });
    }
    if (once) break;
    await Bun.sleep(cfg.pollSeconds * 1000);
  }
}

export { finish, tick }; // für Tests

if ((import.meta as any).main) main();
