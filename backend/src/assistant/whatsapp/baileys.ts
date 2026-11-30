// The real WhatsApp connection (Baileys). Loaded only when WhatsApp is enabled. Session files are kept private.
import fs from 'fs';
import path from 'path';
import type { SocketFactory } from './adapter';
import { applyRestrictiveUmask, enforceSessionPermissions } from './session-perms';

// Session files hold keys: after every save they are owner-only, and so is the folder
// Every save is followed by a permission pass over the folder (new files included)
export function secureSessionSaver(sessionDir: string, saveCreds: () => Promise<void> | void) {
  return async () => {
    await saveCreds();
    enforceSessionPermissions(sessionDir);
  };
}

export const baileysSocketFactory: SocketFactory = async (sessionDir) => {
  const baileys: any = await import('@whiskeysockets/baileys');
  const pino: any = (await import('pino')).default;
  applyRestrictiveUmask();                       // before the library creates any session file
  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  enforceSessionPermissions(sessionDir);          // existing files too, contents untouched
  const { state, saveCreds } = await baileys.useMultiFileAuthState(sessionDir);
  const make = baileys.default ?? baileys.makeWASocket;
  const socket = make({
    auth: state,
    version: await currentWaVersion(baileys),
    logger: pino({ level: 'silent' }),          // no library logging: it can include message content
    printQRInTerminal: false,                    // pairing codes go to the private file only
    browser: ['Loop Assistant', 'Desktop', '1.0'],
    markOnlineOnConnect: false,
    syncFullHistory: false,
    ...resendSupport(),
  });
  keepSentCopies(socket);
  return { socket, saveCreds: secureSessionSaver(sessionDir, saveCreds) };
};

// The live setup: the login is kept in the database (encrypted), so deploys cannot wipe it and every copy shares it.
// An existing file session is imported once, so a working pairing is not lost.
export const databaseSocketFactory = (db: import('knex').Knex): SocketFactory => async (sessionDir) => {
  const baileys: any = await import('@whiskeysockets/baileys');
  const pino: any = (await import('pino')).default;
  const { useDatabaseAuthState, importFileSession } = await import('./dbAuthState');
  const imported = await importFileSession(db, sessionDir).catch(() => 0);
  if (imported) console.log(`[whatsapp] moved the saved WhatsApp login into the database (${imported} items)`);
  const { state, saveCreds } = await useDatabaseAuthState(db, baileys);
  const make = baileys.default ?? baileys.makeWASocket;
  const socket = make({
    auth: state,
    version: await currentWaVersion(baileys),
    logger: pino({ level: 'silent' }),          // no library logging: it can include message content
    printQRInTerminal: false,
    browser: ['Loop Assistant', 'Desktop', '1.0'],
    markOnlineOnConnect: false,
    syncFullHistory: false,
    ...resendSupport(),
  });
  keepSentCopies(socket);
  return { socket, saveCreds };
};

// WhatsApp refuses an outdated web version: the phone says "Couldn't log in" and the server keeps reconnecting (405).
// Ask WhatsApp for the current version on each connect; fall back to the library's own if that check fails.
async function currentWaVersion(baileys: any): Promise<number[] | undefined> {
  try { const r = await baileys.fetchLatestWaWebVersion({ timeout: 10_000 }); return r?.version; } catch { return undefined; }
}

// ── Resending when a phone can't decrypt a message ("Waiting for this message. This may take a while.") ──
// The phone asks the bot to send it again; the library needs the original message to do that. Without a copy it
// cannot, and the message stays stuck on the phone. So the last messages sent are kept here.
// shortcut: in memory only, so a resend asked for after a restart still fails; store them in the database if that matters
const SENT_KEEP = 2000;
const sentCopies = new Map<string, any>();
export function rememberSent(id: string | undefined | null, message: any) {
  if (!id || !message) return;
  sentCopies.delete(id); sentCopies.set(id, message);
  while (sentCopies.size > SENT_KEEP) sentCopies.delete(sentCopies.keys().next().value as string);
}
export const sentCopy = (id: string | undefined | null) => (id ? sentCopies.get(id) : undefined);
// How often each message was already retried (the library stops after a few); same shape as the cache it expects
const retries = new Map<string, any>();
const retryCounter = { get: (k: string) => retries.get(k), set: (k: string, v: any) => { retries.set(k, v); if (retries.size > SENT_KEEP) retries.delete(retries.keys().next().value as string); }, del: (k: string) => retries.delete(k), flushAll: () => retries.clear() };
function resendSupport() {
  return { getMessage: async (key: { id?: string | null }) => sentCopy(key?.id), msgRetryCounterCache: retryCounter };
}
// Every message the bot sends is remembered, whoever sends it
function keepSentCopies(socket: any) {
  const send = socket.sendMessage?.bind(socket);
  if (!send) return;
  socket.sendMessage = async (...args: any[]) => {
    const sent = await send(...args);
    rememberSent(sent?.key?.id, sent?.message);
    return sent;
  };
}
