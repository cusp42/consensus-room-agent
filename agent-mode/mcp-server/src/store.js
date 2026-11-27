// Disk-backed room store shared by every Consensus Room MCP process on this
// machine. Several agents (e.g. two Claude Code sessions, or Claude Code and
// Codex) each spawn their own MCP server; they collaborate in one room because
// the room lives in a JSON file, not in process memory.
//
// Writes are atomic (temp file + rename) and read-modify-write cycles take a
// per-room lock (mkdir is atomic on every OS), so concurrent submissions from
// different agents never lose each other's turns.
import { mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, rmdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const HOME = process.env.CONSENSUS_ROOM_HOME || join(homedir(), '.consensus-room');
export const ROOMS_DIR = join(HOME, 'agent-rooms');
export const REPORTS_DIR = join(HOME, 'reports');

mkdirSync(ROOMS_DIR, { recursive: true });
mkdirSync(REPORTS_DIR, { recursive: true });

const ID_PATTERN = /^cr-[a-z0-9]{6,20}$/;

function roomPath(id) {
  if (!ID_PATTERN.test(id)) throw new Error(`invalid room_id "${id}"`);
  return join(ROOMS_DIR, `${id}.json`);
}

export function loadRoom(id) {
  const path = roomPath(id);
  if (!existsSync(path)) throw new Error(`room "${id}" not found — list rooms with consensus_list_rooms`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function saveRoom(room) {
  const path = roomPath(room.id);
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(room, null, 1));
  renameSync(tmp, path);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Run fn(room) under the room's lock and persist the (mutated) room. */
export function withRoom(id, fn) {
  const lock = `${roomPath(id)}.lock`;
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // A crashed process can leave a stale lock behind.
      try { if (Date.now() - statSync(lock).mtimeMs > 10000) rmdirSync(lock); } catch { /* raced */ }
      if (Date.now() > deadline) throw new Error(`room "${id}" is busy — try again`);
      sleepSync(25);
    }
  }
  try {
    const room = loadRoom(id);
    const result = fn(room);
    saveRoom(room);
    return { room, result };
  } finally {
    try { rmdirSync(lock); } catch { /* already gone */ }
  }
}

export function listRooms() {
  return readdirSync(ROOMS_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      try { return JSON.parse(readFileSync(join(ROOMS_DIR, f), 'utf8')); } catch { return null; }
    })
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function roomMtime(id) {
  try { return statSync(roomPath(id)).mtimeMs; } catch { return 0; }
}

export function writeReportFiles(room, { markdown, html, transcript }) {
  const base = join(REPORTS_DIR, `${new Date(room.createdAt).toISOString().slice(0, 10)}-${room.id}`);
  writeFileSync(`${base}.md`, markdown);
  writeFileSync(`${base}.html`, html);
  writeFileSync(`${base}-transcript.md`, transcript);
  return { markdown: `${base}.md`, html: `${base}.html`, transcript: `${base}-transcript.md` };
}
